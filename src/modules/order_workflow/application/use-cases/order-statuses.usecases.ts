import { randomUUID } from 'node:crypto'

import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'

import { salesOf } from '../../../status_order/domain/ports/sale-records.port'
import { statusCategory, WorkflowError } from '../../domain/workflow'

/** State given to statuses created by the store: internal "in progress" (never 4/5). */
export const CUSTOM_STATUS_STATE = 2
const MAX_NAME = 40

export type StatusRow = {
  idStatus: string; name: string; description: string | null; color: string | null
  backgroundColor: string | null; state: number; priority: number; active: boolean | number
}
export type CreateStatusInput = { name: string; description?: string | null; color?: string | null; backgroundColor?: string | null }
export type UpdateStatusInput = CreateStatusInput & { idStatus: string }

export type StatusTx = (work: (tx: TransactionPort) => Promise<unknown>) => Promise<unknown>

const cleanName = (raw: string) => {
  const name = String(raw ?? '').trim().replace(/\s+/g, ' ').toUpperCase()

  if (!name || name.length > MAX_NAME) throw new WorkflowError('WORKFLOW_INVALID_INPUT', `El nombre es obligatorio y admite hasta ${MAX_NAME} caracteres.`)

  return name
}
/** Same detection as table-sessions: the DB unique on "name" settles races the pre-checks cannot see. */
const isUniqueViolation = (error: unknown) =>
  /unique|duplicate key|23505/i.test(error instanceof Error ? `${error.name} ${error.message}` : String(error))
const nameTaken = (name: string) => (error: unknown): never => {
  if (isUniqueViolation(error)) throw new WorkflowError('WORKFLOW_STATUS_NAME_TAKEN', `Ya existe un estado llamado ${name}.`)
  throw error
}
const hex = (value?: string | null) => {
  if (value === undefined || value === null || value === '') return null
  if (!/^#[0-9A-Fa-f]{6}$/.test(value)) throw new WorkflowError('WORKFLOW_INVALID_INPUT', 'Los colores deben ser hexadecimales (#RRGGBB).')

  return value
}

/**
 * Store-managed order statuses. Everything the store creates is INTERNAL; the
 * system statuses (PENDIENTE and the financial CONCLUIDA, RECHAZADA) are never
 * created, renamed or removed here, and financial ones are never re-stated or reordered.
 */
export class ManageOrderStatusesUseCase {
  constructor (private readonly storeId: string, private readonly transaction: <T>(work: (tx: TransactionPort) => Promise<T>) => Promise<T>,
    private readonly isSystem: (name: string) => boolean,
    /** Takes the workflow writers' lock (order_workflow head row) so a concurrent save cannot re-add the status. */
    private readonly lockWorkflow?: (tx: TransactionPort) => Promise<void>,
    /** Other modules' settings of a removed status, in the same transaction (order_notifications). */
    private readonly onRemoved?: (tx: TransactionPort, idStatus: string) => Promise<void>) {}

  private async all (tx: TransactionPort): Promise<StatusRow[]> {
    return (await tx.query<StatusRow>(`SELECT "idStatus","name","description","color","backgroundColor","state","priority","active"
      FROM ${tx.table('order_status_types')}`)).map(r => ({ ...r, state: Number(r.state), priority: Number(r.priority ?? 0) }))
  }

  private async one (tx: TransactionPort, idStatus: string): Promise<StatusRow> {
    const row = (await this.all(tx)).find(s => s.idStatus === idStatus && (s.active === true || Number(s.active) === 1))

    if (!row) throw new WorkflowError('WORKFLOW_UNKNOWN_STATUS', 'El estado no existe o está inactivo.')

    return row
  }

  /** Inactive (removed) row holding the name; "name" is unique in the table, so it still blocks it. */
  private removedNamed (rows: StatusRow[], name: string): StatusRow | undefined {
    const removed = rows.filter(r => !(r.active === true || Number(r.active) === 1))

    return removed.find(r => r.name === name) ?? removed.find(r => r.name.trim().toUpperCase() === name)
  }

  private assertUniqueName (rows: StatusRow[], name: string, exceptId?: string) {
    const taken = rows.some(r => (r.active === true || Number(r.active) === 1) && r.idStatus !== exceptId && r.name.trim().toUpperCase() === name)

    // System names are reserved on create AND rename: a custom status renamed to one would become undeletable.
    if (taken || this.isSystem(name)) throw new WorkflowError('WORKFLOW_STATUS_NAME_TAKEN', `Ya existe un estado llamado ${name}.`)
  }

  async create (input: CreateStatusInput): Promise<StatusRow> {
    const name = cleanName(input.name)

    return this.transaction(async tx => {
      const rows = await this.all(tx)

      this.assertUniqueName(rows, name)
      // Last of the internal statuses; financial columns are always shown after them.
      const priority = Math.max(0, ...rows.filter(r => statusCategory(r.state) === 'INTERNAL').map(r => r.priority)) + 1
      const now = new Date()
      // "name" is unique in the table: a removed (inactive) status still holds it, so it is revived
      // with its idStatus, keeping the board history that points at it.
      const removed = this.removedNamed(rows, name)

      if (removed) {
        // A financial row (legacy seeds) is never revived as internal: its sales would move to an internal column.
        if (statusCategory(removed.state) === 'FINANCIAL') {
          throw new WorkflowError('WORKFLOW_STATUS_NAME_TAKEN', `${name} pertenece a un estado financiero inactivo. Usa otro nombre.`)
        }
        const revived = { ...removed, name, description: input.description?.trim() || null, color: hex(input.color),
          backgroundColor: hex(input.backgroundColor), priority, active: true }

        await tx.exec(`UPDATE ${tx.table('order_status_types')} SET "name"=:name,"description"=:description,"color"=:color,
          "backgroundColor"=:backgroundColor,"state"=:state,"priority"=:priority,"active"=:active,"updatedAt"=:now
          WHERE "idStatus"=:idStatus`, { ...revived, now })

        return revived
      }
      const row = { idStatus: randomUUID(), name, description: input.description?.trim() || null, color: hex(input.color),
        backgroundColor: hex(input.backgroundColor), state: CUSTOM_STATUS_STATE, priority, active: true }

      await tx.exec(`INSERT INTO ${tx.table('order_status_types')}
        ("idStatus","name","description","color","backgroundColor","state","priority","active","createdAt","updatedAt")
        VALUES (:idStatus,:name,:description,:color,:backgroundColor,:state,:priority,:active,:now,:now)`, { ...row, now })

      return row
    }).catch(nameTaken(name))
  }

  async update (input: UpdateStatusInput): Promise<StatusRow> {
    return this.transaction(async tx => {
      const current = await this.one(tx, input.idStatus)
      const system = this.isSystem(current.name)
      let name = current.name

      if (input.name !== undefined && input.name !== null && cleanName(input.name) !== current.name.trim().toUpperCase()) {
        if (system || statusCategory(current.state) === 'FINANCIAL') {
          throw new WorkflowError('WORKFLOW_SYSTEM_STATUS', `${current.name} es un estado del sistema: su nombre no se cambia.`)
        }
        name = cleanName(input.name)
        const rows = await this.all(tx)

        this.assertUniqueName(rows, name, current.idStatus)
        // Inactive rows count too: "name" is unique in the table, so the UPDATE would fail opaquely.
        if (this.removedNamed(rows, name)) {
          throw new WorkflowError('WORKFLOW_STATUS_NAME_TAKEN', `Hay un estado eliminado llamado ${name}. Créalo de nuevo con ese nombre para recuperarlo, o usa otro nombre.`)
        }
      }
      const next = { ...current, name,
        description: input.description !== undefined ? (input.description?.trim() || null) : current.description,
        color: input.color !== undefined ? hex(input.color) : current.color,
        backgroundColor: input.backgroundColor !== undefined ? hex(input.backgroundColor) : current.backgroundColor }

      await tx.exec(`UPDATE ${tx.table('order_status_types')} SET "name"=:name,"description"=:description,"color"=:color,
        "backgroundColor"=:backgroundColor,"updatedAt"=:now WHERE "idStatus"=:idStatus`, { ...next, now: new Date() })

      return next
    }).catch(nameTaken(String(input.name ?? '').trim().toUpperCase()))
  }

  /** Soft delete (active=false) so board history keeps resolving; only empty non-system statuses (seeded ESPERA…LISTOS included). */
  async remove (idStatus: string): Promise<boolean> {
    return this.transaction(async tx => {
      // Same lock as a board move into this status: either the move lands first (and the count sees it)
      // or the status is already inactive when the move reads it.
      await tx.exec(`UPDATE ${tx.table('order_status_types')} SET "updatedAt"="updatedAt" WHERE "idStatus"=:id`, { id: idStatus })
      const current = await this.one(tx, idStatus)

      if (this.isSystem(current.name) || statusCategory(current.state) === 'FINANCIAL') {
        throw new WorkflowError('WORKFLOW_SYSTEM_STATUS', `${current.name} es un estado del sistema y no se puede eliminar.`)
      }
      if (await salesOf(tx).countInStatus(tx, this.storeId, idStatus) > 0) {
        throw new WorkflowError('WORKFLOW_STATUS_IN_USE', `${current.name} tiene órdenes. Muévelas a otro estado antes de eliminarlo.`)
      }
      await tx.exec(`UPDATE ${tx.table('order_status_types')} SET "active"=:inactive,"updatedAt"=:now WHERE "idStatus"=:id`,
        { inactive: false, now: new Date(), id: idStatus })
      // The workflow must not keep pointing at a removed status. A tenant without the workflow tables
      // yet would abort a Postgres transaction on the error, hence the savepoint.
      await tx.exec('SAVEPOINT order_workflow_cleanup')
      try {
        await this.lockWorkflow?.(tx)
        await tx.exec(`DELETE FROM ${tx.table('order_workflow_transitions')} WHERE "idStore"=:store AND ("fromStatusId"=:id OR "toStatusId"=:id)`,
          { store: this.storeId, id: idStatus })
        await tx.exec(`DELETE FROM ${tx.table('order_workflow_locks')} WHERE "idStore"=:store AND "statusId"=:id`, { store: this.storeId, id: idStatus })
        await tx.exec('RELEASE SAVEPOINT order_workflow_cleanup')
      } catch (error) {
        if (!/no such table|does not exist/i.test(String(error instanceof Error ? error.message : error))) throw error
        await tx.exec('ROLLBACK TO SAVEPOINT order_workflow_cleanup')
      }
      await this.onRemoved?.(tx, idStatus)

      return true
    })
  }

  /** Reorders INTERNAL statuses only; financial ones keep their place at the end. */
  async reorder (items: ReadonlyArray<{ idStatus: string; priority: number }>): Promise<StatusRow[]> {
    return this.transaction(async tx => {
      const rows = await this.all(tx)

      for (const item of items) {
        const row = rows.find(r => r.idStatus === item.idStatus)

        if (!row) throw new WorkflowError('WORKFLOW_UNKNOWN_STATUS', 'Un estado del orden no existe.')
        if (statusCategory(row.state) === 'FINANCIAL') continue
        if (!Number.isSafeInteger(item.priority) || item.priority < 0) throw new WorkflowError('WORKFLOW_INVALID_INPUT', 'Prioridad inválida.')
        await tx.exec(`UPDATE ${tx.table('order_status_types')} SET "priority"=:priority,"updatedAt"=:now WHERE "idStatus"=:id`,
          { priority: item.priority, now: new Date(), id: item.idStatus })
      }

      return (await this.all(tx)).filter(r => r.active === true || Number(r.active) === 1)
    })
  }
}
