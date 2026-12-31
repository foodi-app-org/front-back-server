import { randomUUID } from 'node:crypto'

import type { CashRepository, TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'

import type { OrderWorkflowRepository } from '../../domain/repositories/order-workflow.repository'
import {
 EMPTY_WORKFLOW, type OrderWorkflow, validateWorkflow, WorkflowError, type WorkflowStatus
} from '../../domain/workflow'

/** A tenant created before the workflow existed has no tables yet: treat it as "no workflow". */
const missingTable = (error: unknown) => /no such table|does not exist/i.test(error instanceof Error ? error.message : String(error))

/** Tenant-scoped through the cash TransactionPort (dialect-aware table names, one transaction per save). */
export class SequelizeOrderWorkflowRepository implements OrderWorkflowRepository {
  private readonly cash: CashRepository

  constructor (readonly storeId: string, cash?: CashRepository) {
    this.cash = cash ?? new SequelizeCashRepository(storeId)
  }

  private async load (tx: TransactionPort): Promise<OrderWorkflow> {
    const [head] = await tx.query<{ enabled: number | boolean; version: number | string }>(
      `SELECT "enabled", "version" FROM ${tx.table('order_workflows')} WHERE "idStore" = :store`, { store: this.storeId })

    if (!head) return { ...EMPTY_WORKFLOW }
    const transitions = await tx.query<{ fromStatusId: string; toStatusId: string }>(
      `SELECT "fromStatusId", "toStatusId" FROM ${tx.table('order_workflow_transitions')} WHERE "idStore" = :store
        ORDER BY "fromStatusId", "toStatusId"`, { store: this.storeId })
    const locks = await tx.query<{ statusId: string }>(
      `SELECT "statusId" FROM ${tx.table('order_workflow_locks')} WHERE "idStore" = :store ORDER BY "statusId"`, { store: this.storeId })

    return {
      enabled: head.enabled === true || Number(head.enabled) === 1,
      version: Number(head.version),
      transitions: transitions.map(t => ({ fromStatusId: t.fromStatusId, toStatusId: t.toStatusId })),
      lockedStatusIds: locks.map(l => l.statusId)
    }
  }

  async get (): Promise<OrderWorkflow> {
    try {
      return await (this.cash.read ? this.cash.read(tx => this.load(tx)) : this.cash.transaction(tx => this.load(tx)))
    } catch (error) {
      if (missingTable(error)) return { ...EMPTY_WORKFLOW }
      throw error
    }
  }

  /**
   * Serializes every writer of the store's workflow on its head row: ensures the row exists
   * (concurrent first saves do not collide on the PK) and takes its row lock (Postgres; SQLite
   * already serializes writers). Status removal uses the same lock.
   */
  static async lockHead (tx: TransactionPort, storeId: string): Promise<void> {
    await tx.exec(`INSERT INTO ${tx.table('order_workflows')} ("idStore","enabled","version","updatedBy","updatedAt")
      VALUES (:store,:enabled,0,NULL,:now) ON CONFLICT ("idStore") DO NOTHING`, { store: storeId, enabled: false, now: new Date().toISOString() })
    await tx.exec(`UPDATE ${tx.table('order_workflows')} SET "version"="version" WHERE "idStore"=:store`, { store: storeId })
  }

  async save (workflow: Omit<OrderWorkflow, 'version'>, expectedVersion: number, actorId: string): Promise<OrderWorkflow> {
    return this.cash.transaction(async tx => {
      await SequelizeOrderWorkflowRepository.lockHead(tx, this.storeId)
      const current = await this.load(tx)

      if (current.version !== expectedVersion) {
        throw new WorkflowError('WORKFLOW_VERSION_CONFLICT', 'Otra persona cambió el flujo mientras lo editabas. Recarga y vuelve a intentarlo.')
      }
      // Re-validated under the lock: a status removed meanwhile cannot sneak back into the workflow.
      const statuses = (await tx.query<WorkflowStatus>(`SELECT "idStatus","name","state" FROM ${tx.table('order_status_types')}
        WHERE "active"=:active`, { active: true })).map(r => ({ ...r, state: Number(r.state) }))

      validateWorkflow(workflow, statuses)
      const now = new Date().toISOString()
      const version = current.version + 1

      await tx.exec(`UPDATE ${tx.table('order_workflows')} SET "enabled"=:enabled,"version"=:version,"updatedBy"=:actor,"updatedAt"=:now
        WHERE "idStore"=:store`, { store: this.storeId, enabled: workflow.enabled, version, actor: actorId, now })
      await tx.exec(`DELETE FROM ${tx.table('order_workflow_transitions')} WHERE "idStore"=:store`, { store: this.storeId })
      await tx.exec(`DELETE FROM ${tx.table('order_workflow_locks')} WHERE "idStore"=:store`, { store: this.storeId })
      for (const t of workflow.transitions) {
        await tx.exec(`INSERT INTO ${tx.table('order_workflow_transitions')} ("id","idStore","fromStatusId","toStatusId")
          VALUES (:id,:store,:from,:to)`, { id: randomUUID(), store: this.storeId, from: t.fromStatusId, to: t.toStatusId })
      }
      for (const statusId of workflow.lockedStatusIds) {
        await tx.exec(`INSERT INTO ${tx.table('order_workflow_locks')} ("idStore","statusId") VALUES (:store,:statusId)`,
          { store: this.storeId, statusId })
      }

      return this.load(tx)
    })
  }
}
