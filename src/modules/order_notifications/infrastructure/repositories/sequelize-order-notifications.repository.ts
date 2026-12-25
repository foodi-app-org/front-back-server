import { randomUUID } from 'node:crypto'

import { Op, type Transaction } from 'sequelize'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { statusCategory } from '@modules/order_workflow/domain/workflow'
import { ORDER_STATE_REJECTED } from '@modules/status_order/domain/services/order-board-policy'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { getTenantName } from '@shared/utils/tenant.utils'

import { defaultTemplate, renderTemplate } from '../../domain/message-template'
import {
 EXPIRES_MS, type NotificationReason, type NotificationStatus, type Outcome, SENDING_LEASE_MS, staleness
} from '../../domain/notification-policy'
import type {
  ClaimResult, NotificationSettings, OrderNotification, OrderNotificationsRepository, OrderSnapshot, StageSettings
} from '../../domain/order-notifications.ports'
import {
  SequelizeNotificationOptOutModel, SequelizeNotificationSettingsModel, SequelizeNotificationStageModel, SequelizeOrderNotificationModel
} from '../db/sequelize/models/sequelize-order-notification.models'
import { recipientOf } from './recipient'

const COLUMNS = ['id', 'pCodeRef', 'fromStatusId', 'toStatusId', 'stageName', 'actorId', 'origin', 'status', 'reason',
  'attempts', 'recipientTail', 'createdAtMs', 'nextAttemptAtMs', 'processedAtMs']

type Row = OrderNotification & { message?: string | null }

/** PostgreSQL entrega BIGINT como texto. */
export const toNotification = (row: Row): OrderNotification => ({
  id: row.id, pCodeRef: row.pCodeRef, fromStatusId: row.fromStatusId ?? null, toStatusId: row.toStatusId, stageName: row.stageName,
  actorId: row.actorId, origin: row.origin, status: row.status, reason: row.reason ?? null, attempts: Number(row.attempts),
  recipientTail: row.recipientTail ?? null, createdAtMs: Number(row.createdAtMs), nextAttemptAtMs: Number(row.nextAttemptAtMs),
  processedAtMs: row.processedAtMs === null || row.processedAtMs === undefined ? null : Number(row.processedAtMs)
})

/** Lee los ajustes; dentro de una transacción si se indica (mismo criterio al registrar y al enviar). */
export async function readSettings (schema: string, transaction?: Transaction): Promise<NotificationSettings> {
  const head = await SequelizeNotificationSettingsModel.schema(schema).findOne({ attributes: ['enabled'], raw: true, transaction }) as unknown as { enabled: boolean | number } | null

  const stages = await SequelizeNotificationStageModel.schema(schema).findAll({ attributes: ['statusId', 'enabled', 'template'], raw: true, transaction }) as unknown as StageSettings[]

  return { configured: head !== null, enabled: Boolean(head?.enabled), stages: stages.map(stage => ({ ...stage, enabled: Boolean(stage.enabled) })) }
}

type SaleRow = { saleNo: number, partitionKey: string, idStatus: string, boardStatusId: string | null }

export class SequelizeOrderNotificationsRepository implements OrderNotificationsRepository {
  private readonly schema: string

  private readonly cash: SequelizeCashRepository

  constructor (private readonly storeId: string) {
    this.schema = getTenantName(storeId)
    this.cash = new SequelizeCashRepository(storeId)
  }

  private get rows () { return SequelizeOrderNotificationModel.schema(this.schema) }

  private write<T> (work: (transaction: Transaction, tx: TransactionPort) => Promise<T>): Promise<T> {
    return this.cash.transaction((tx, transaction) => work(transaction, tx))
  }

  private async one (id: string, transaction?: Transaction): Promise<OrderNotification | null> {
    const row = await this.rows.findOne({ where: { id }, attributes: COLUMNS, raw: true, transaction }) as unknown as Row | null

    return row && toNotification(row)
  }

  settings (): Promise<NotificationSettings> { return readSettings(this.schema) }

  async stages (transaction?: Transaction): Promise<Array<{ statusId: string, name: string }>> {
    const rows = await models.StatusOrderTypes.schema(this.schema).findAll({
      where: { active: true }, attributes: ['idStatus', 'name', 'state', 'priority'], raw: true, transaction
    }) as unknown as Array<{ idStatus: string, name: string, state: number, priority: number | null }>

    return rows.filter(row => statusCategory(Number(row.state)) === 'INTERNAL')
      .sort((a, b) => Number(a.priority ?? a.state) - Number(b.priority ?? b.state))
      .map(row => ({ statusId: row.idStatus, name: row.name }))
  }

  async storeName (): Promise<string> {
    const store = await models.Store.schema('public').findOne({ where: { idStore: this.storeId }, attributes: ['storeName'], raw: true }) as unknown as { storeName: string | null } | null

    return store?.storeName?.trim() || 'nuestro comercio'
  }

  async setEnabled (enabled: boolean, actorId: string, firstTime: (stages: Array<{ statusId: string, name: string }>) => StageSettings[]): Promise<void> {
    const at = { updatedBy: actorId, updatedAtMs: Date.now() }

    await this.write(async transaction => {
      const stages = SequelizeNotificationStageModel.schema(this.schema)
      const { configured, stages: saved } = await readSettings(this.schema, transaction)

      await SequelizeNotificationSettingsModel.schema(this.schema).upsert({ idStore: this.storeId, enabled, ...at }, { transaction })
      // Primera activación: completa las etapas sin preferencia y respeta las que ya se editaron.
      if (enabled && !configured) {
        const known = new Set(saved.map(stage => stage.statusId))
        const missing = firstTime(await this.stages(transaction)).filter(stage => !known.has(stage.statusId))
        await stages.bulkCreate(missing.map(stage => ({ ...stage, ...at })), { transaction })
      }
      if (!enabled) await this.skipPending({}, transaction)
    })
  }

  async saveStage (stage: StageSettings, actorId: string): Promise<void> {
    await this.write(async transaction => {
      await SequelizeNotificationStageModel.schema(this.schema).upsert({ ...stage, updatedBy: actorId, updatedAtMs: Date.now() }, { transaction })
      if (!stage.enabled) await this.skipPending({ toStatusId: stage.statusId }, transaction)
    })
  }

  /** Los automáticos que aún no salen dejan de corresponder en cuanto se apagan. */
  private async skipPending (where: { toStatusId?: string }, transaction: Transaction): Promise<void> {
    const now = Date.now()

    await this.rows.update({ status: 'SKIPPED', reason: 'SETTINGS_OFF', updatedAtMs: now, processedAtMs: now },
      { where: { ...where, status: 'PENDING', origin: 'AUTO' }, transaction })
  }

  /** SQL: `sale_index` no tiene modelo Sequelize. */
  private async sale (pCodeRef: string, transaction?: Transaction): Promise<SaleRow | null> {
    const sql = sequelizeSqlPort(this.storeId, transaction)
    const [sale] = await sql.query<SaleRow>(
      `SELECT "saleNo","partitionKey","idStatus","boardStatusId" FROM ${sql.table('sale_index')} WHERE "pCodeRef" = :ref`, { ref: pCodeRef })

    return sale ?? null
  }

  async order (pCodeRef: string, transaction?: Transaction): Promise<OrderSnapshot | null> {
    const sale = await this.sale(pCodeRef, transaction)

    if (!sale) return null
    const columnId = sale.boardStatusId ?? sale.idStatus
    const statuses = await models.StatusOrderTypes.schema(this.schema).findAll({
      where: { idStatus: [...new Set([columnId, sale.idStatus])] }, attributes: ['idStatus', 'name', 'state'], raw: true, transaction
    }) as unknown as Array<{ idStatus: string, name: string, state: number }>
    const column = statuses.find(status => status.idStatus === columnId)
    const stage = column && statusCategory(Number(column.state)) === 'INTERNAL' ? column : null

    return {
      pCodeRef,
      stageId: stage?.idStatus ?? null,
      stageName: stage?.name ?? null,
      rejected: Number(statuses.find(status => status.idStatus === sale.idStatus)?.state) === ORDER_STATE_REJECTED,
      recipient: await recipientOf(sequelizeSqlPort(this.storeId, transaction), this.schema, sale, transaction)
    }
  }

  async setOptOut (clientId: string, optedOut: boolean, actorId: string): Promise<void> {
    const model = SequelizeNotificationOptOutModel.schema(this.schema)

    await this.write(async transaction => {
      if (optedOut) await model.upsert({ clientId, updatedBy: actorId, updatedAtMs: Date.now() }, { transaction })
      else await model.destroy({ where: { clientId }, transaction })
    })
  }

  async latest (pCodeRefs: readonly string[]): Promise<OrderNotification[]> {
    if (!pCodeRefs.length) return []
    const rows = await this.rows.findAll({ where: { pCodeRef: [...pCodeRefs] }, attributes: COLUMNS, order: [['createdAtMs', 'ASC']], raw: true }) as unknown as Row[]

    return [...new Map(rows.map(row => [row.pCodeRef, toNotification(row)])).values()]
  }

  async history (pCodeRef: string, limit: number): Promise<OrderNotification[]> {
    const rows = await this.rows.findAll({ where: { pCodeRef }, attributes: COLUMNS, order: [['createdAtMs', 'DESC']], limit, raw: true }) as unknown as Row[]

    return rows.map(toNotification)
  }

  async byKey (dedupeKey: string): Promise<OrderNotification | null> {
    const row = await this.rows.findOne({ where: { dedupeKey }, attributes: COLUMNS, raw: true }) as unknown as Row | null

    return row && toNotification(row)
  }

  async addManual (input: Parameters<OrderNotificationsRepository['addManual']>[0]): Promise<OrderNotification | null> {
    return this.write(async (transaction, tx) => {
      await this.lockOrder(tx, input.pCodeRef)
      const existing = await this.rows.findOne({ where: { dedupeKey: input.dedupeKey }, attributes: COLUMNS, raw: true, transaction }) as unknown as Row | null

      if (existing) return toNotification(existing)
      const sale = await this.sale(input.pCodeRef, transaction)

      if (!sale || (sale.boardStatusId ?? sale.idStatus) !== input.stageId) return null
      await this.rows.update({ status: 'SKIPPED', reason: 'REPLACED', message: null, updatedAtMs: input.nowMs, processedAtMs: input.nowMs },
        { where: { pCodeRef: input.pCodeRef, status: 'PENDING' }, transaction })
      const id = randomUUID()

      await this.rows.create({
        id, dedupeKey: input.dedupeKey, pCodeRef: input.pCodeRef, fromStatusId: null, toStatusId: input.stageId, stageName: input.stageName,
        actorId: input.actorId, origin: 'MANUAL', status: 'PENDING', reason: null, attempts: 0, recipientTail: input.recipientTail,
        message: input.message, createdAtMs: input.nowMs, nextAttemptAtMs: input.nowMs, updatedAtMs: input.nowMs, processedAtMs: null
      }, { transaction })

      return this.one(id, transaction)
    })
  }

  /** Mismo candado que el movimiento del tablero: mover y avisar un pedido se serializan. */
  private async lockOrder (tx: TransactionPort, pCodeRef: string): Promise<void> {
    await tx.exec(`UPDATE ${tx.table('sale_index')} SET "pCodeRef" = "pCodeRef" WHERE "pCodeRef" = :ref`, { ref: pCodeRef })
  }

  /** Cambia el estado solo si sigue en `from`: quien llega segundo no hace nada. */
  private async transition (id: string, from: NotificationStatus, values: Record<string, unknown>, nowMs: number, transaction?: Transaction): Promise<boolean> {
    const [changed] = await this.rows.update({ ...values, updatedAtMs: nowMs }, { where: { id, status: from }, transaction })

    return changed > 0
  }

  async cancel (id: string, nowMs: number): Promise<OrderNotification | null> {
    return this.write(async transaction => {
      await this.transition(id, 'PENDING', { status: 'SKIPPED', reason: 'USER', message: null, processedAtMs: nowMs }, nowMs, transaction)

      return this.one(id, transaction)
    })
  }

  async due (nowMs: number, limit: number): Promise<OrderNotification[]> {
    const rows = await this.rows.findAll({
      where: { status: 'PENDING', nextAttemptAtMs: { [Op.lte]: nowMs } }, attributes: COLUMNS,
      order: [['nextAttemptAtMs', 'ASC'], ['createdAtMs', 'ASC']], limit, raw: true
    }) as unknown as Row[]

    return rows.map(toNotification)
  }

  async nextDueAtMs (): Promise<number | null> {
    const [pending, sending] = await Promise.all([
      this.rows.min('nextAttemptAtMs', { where: { status: 'PENDING' } }) as Promise<number | string | null>,
      this.rows.min('updatedAtMs', { where: { status: 'SENDING' } }) as Promise<number | string | null>
    ])
    const candidates = [pending === null ? null : Number(pending), sending === null ? null : Number(sending) + SENDING_LEASE_MS].filter((at): at is number => at !== null)

    return candidates.length ? Math.min(...candidates) : null
  }

  async sweep (nowMs: number): Promise<string[]> {
    const expired = { status: 'PENDING', createdAtMs: { [Op.lt]: nowMs - EXPIRES_MS } }
    const orphaned = { status: 'SENDING', updatedAtMs: { [Op.lt]: nowMs - SENDING_LEASE_MS } }
    const affected = await this.rows.findAll({ where: { [Op.or]: [expired, orphaned] }, attributes: ['pCodeRef'], raw: true }) as unknown as Array<{ pCodeRef: string }>

    if (!affected.length) return []
    const closed = { message: null, updatedAtMs: nowMs, processedAtMs: nowMs }

    await this.write(async transaction => {
      await this.rows.update({ status: 'OBSOLETE', reason: 'EXPIRED', ...closed }, { where: expired, transaction })
      await this.rows.update({ status: 'UNCONFIRMED', reason: 'INTERRUPTED', ...closed }, { where: orphaned, transaction })
    })

    return affected.map(row => row.pCodeRef)
  }

  async deferDue (nowMs: number, nextAttemptAtMs: number, reason: NotificationReason): Promise<string[]> {
    const where = { status: 'PENDING', nextAttemptAtMs: { [Op.lte]: nowMs } }

    return this.write(async transaction => {
      const rows = await this.rows.findAll({ where, attributes: ['pCodeRef'], raw: true, transaction }) as unknown as Array<{ pCodeRef: string }>

      await this.rows.update({ nextAttemptAtMs, reason, updatedAtMs: nowMs }, { where, transaction })

      return rows.map(row => row.pCodeRef)
    })
  }

  async claim (id: string, refunded: boolean, nowMs: number): Promise<ClaimResult> {
    const storeName = await this.storeName()

    return this.write(async (transaction, tx) => {
      const candidate = await this.one(id, transaction)

      if (!candidate || candidate.status !== 'PENDING') return { kind: 'BUSY' }
      await this.lockOrder(tx, candidate.pCodeRef)
      const inFlight = await this.rows.count({ where: { pCodeRef: candidate.pCodeRef, status: 'SENDING' }, transaction })

      if (inFlight > 0) return { kind: 'BUSY' }
      // Se relee con el pedido bloqueado: un movimiento pudo retirar el aviso mientras se esperaba.
      const row = await this.rows.findOne({ where: { id, status: 'PENDING' }, attributes: [...COLUMNS, 'message'], raw: true, transaction }) as unknown as Row | null

      if (!row) return { kind: 'BUSY' }
      const close = async (status: NotificationStatus, reason: NotificationReason): Promise<ClaimResult> => {
        await this.transition(id, 'PENDING', { status, reason, message: null, processedAtMs: nowMs }, nowMs, transaction)

        return { kind: 'CLOSED', notification: { ...toNotification(row), status, reason, processedAtMs: nowMs } }
      }
      const [order, settings] = [await this.order(row.pCodeRef, transaction), await readSettings(this.schema, transaction)]
      const stage = settings.stages.find(item => item.statusId === row.toStatusId)
      const stale = staleness({
        origin: row.origin, automationEnabled: settings.enabled, stageEnabled: stage?.enabled === true, stageId: row.toStatusId,
        currentStageId: order?.stageId ?? null, orderClosed: refunded || !order || order.rejected, ageMs: nowMs - Number(row.createdAtMs)
      })

      if (stale) return close(stale.status, stale.reason)
      const { recipient, stageName } = order!

      if (recipient.issue || !recipient.phone) return close('SKIPPED', recipient.issue ?? 'NO_PHONE')

      const attempts = Number(row.attempts) + 1
      const message = row.message ?? renderTemplate(stage?.template ?? defaultTemplate(stageName ?? ''), {
        nombre_cliente: recipient.name, codigo_pedido: row.pCodeRef, nombre_comercio: storeName, nombre_etapa: stageName
      })

      await this.transition(id, 'PENDING', { status: 'SENDING', reason: null, attempts, recipientTail: recipient.tail }, nowMs, transaction)

      return { kind: 'SEND', phone: recipient.phone, message, attempts, notification: { ...toNotification(row), status: 'SENDING', attempts } }
    })
  }

  async complete (id: string, outcome: Outcome, nowMs: number): Promise<OrderNotification | null> {
    return this.write(async transaction => {
      const values = outcome.status === 'PENDING'
        ? { status: 'PENDING', reason: outcome.reason, nextAttemptAtMs: nowMs + outcome.retryInMs }
        : { status: outcome.status, reason: outcome.reason, message: null, processedAtMs: nowMs }

      await this.transition(id, 'SENDING', values, nowMs, transaction)

      return this.one(id, transaction)
    })
  }

  async close (id: string, status: NotificationStatus, reason: NotificationReason, nowMs: number): Promise<void> {
    await this.write(transaction => this.transition(id, 'PENDING', { status, reason, message: null, processedAtMs: nowMs }, nowMs, transaction))
  }

  async purge (beforeMs: number): Promise<void> {
    const where = { status: { [Op.notIn]: ['PENDING', 'SENDING'] }, createdAtMs: { [Op.lt]: beforeMs } }

    // La lectura evita abrir una escritura cuando no hay nada que borrar.
    if (await this.rows.findOne({ where, attributes: ['id'], raw: true })) await this.write(transaction => this.rows.destroy({ where, transaction }))
  }
}
