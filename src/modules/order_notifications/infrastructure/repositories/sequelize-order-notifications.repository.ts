import { randomUUID } from 'node:crypto'

import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { statusCategory } from '@modules/order_workflow/domain/workflow'
import { partitionRouter } from '@modules/partitioning/main/partition-catalog'
import { ORDER_STATE_REJECTED } from '@modules/status_order/domain/services/order-board-policy'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { getTenantName } from '@shared/utils/tenant.utils'
import { literal, Op, type Transaction } from 'sequelize'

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

type Row = OrderNotification & { dedupeKey?: string, message?: string | null }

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

type SaleRow = { saleId: string, saleNo: number, partitionKey: string, idStatus: string, boardStatusId: string | null }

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

  async one (id: string, transaction?: Transaction): Promise<OrderNotification | null> {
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

      // Nunca se activó: no hay nada que apagar, y guardar la fila anularía la primera activación.
      if (!enabled && !configured) return
      await SequelizeNotificationSettingsModel.schema(this.schema).upsert({ idStore: this.storeId, enabled, ...at }, { transaction })
      // Primera activación: completa las etapas sin preferencia y respeta las que ya se editaron.
      if (enabled && !configured) {
        const known = new Set(saved.map(stage => stage.statusId))
        const missing = firstTime(await this.stages(transaction)).filter(stage => !known.has(stage.statusId))

        await stages.bulkCreate(missing.map(stage => ({ ...stage, ...at })), { transaction, ignoreDuplicates: true })
      }
      if (!enabled) await this.skipPending({}, transaction)
    })
  }

  async saveStage ({ statusId, enabled, template }: Parameters<OrderNotificationsRepository['saveStage']>[0], actorId: string,
    initial: Omit<StageSettings, 'statusId'> = { enabled: false, template: null }): Promise<void> {
    const change = { ...(enabled === undefined ? {} : { enabled }), ...(template === undefined ? {} : { template }), updatedBy: actorId, updatedAtMs: Date.now() }

    await this.write(async transaction => {
      const stages = SequelizeNotificationStageModel.schema(this.schema)

      await stages.bulkCreate([{ ...initial, ...change, statusId }], { transaction, ignoreDuplicates: true })
      await stages.update(change, { where: { statusId }, transaction })
      if (enabled === false) await this.skipPending({ toStatusId: statusId }, transaction)
    })
  }

  /**
   * Los automáticos que aún no salen dejan de corresponder en cuanto se apagan. Los que están en
   * envío quedan marcados: si no salieron, `complete` no los reintenta aunque se vuelva a encender.
   * Una sola sentencia (CASE) para que un cambio PENDING↔SENDING simultáneo no escape a ninguna.
   */
  private async skipPending (where: { toStatusId?: string }, transaction: Transaction): Promise<void> {
    const now = Date.now()
    const ifPending = (value: string, column: string) => literal(`CASE WHEN "status" = 'PENDING' THEN ${value} ELSE "${column}" END`)

    await this.rows.update({
      status: ifPending('\'SKIPPED\'', 'status'), reason: 'SETTINGS_OFF', updatedAtMs: ifPending(String(now), 'updatedAtMs'), processedAtMs: ifPending(String(now), 'processedAtMs')
    }, { where: { ...where, status: ['PENDING', 'SENDING'], origin: 'AUTO' }, transaction })
  }

  /** SQL: `sale_index` no tiene modelo Sequelize. */
  private async sale (pCodeRef: string, transaction?: Transaction): Promise<SaleRow | null> {
    const sql = sequelizeSqlPort(this.storeId, transaction)
    const [sale] = await sql.query<SaleRow>(
      `SELECT "saleId","saleNo","partitionKey","idStatus","boardStatusId" FROM ${sql.table('sale_index')} WHERE "pCodeRef" = :ref`, { ref: pCodeRef })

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
      closed: Number(statuses.find(status => status.idStatus === sale.idStatus)?.state) === ORDER_STATE_REJECTED || await this.cancelled(sale.saleId, transaction),
      recipient: await recipientOf(sequelizeSqlPort(this.storeId, transaction), this.schema, sale, transaction)
    }
  }

  /**
   * La venta tiene una cancelación en curso o completada. Cuenta desde que se pide, no desde que el
   * dinero vuelve; retirada, el pedido sigue. Una devolución parcial no pasa por aquí.
   * SQL: `sale_cancellation_operations` no tiene modelo Sequelize.
   */
  private async cancelled (saleId: string, transaction?: Transaction): Promise<boolean> {
    const sql = sequelizeSqlPort(this.storeId, transaction)
    const [operation] = await sql.query<{ id: string }>(
      `SELECT "id" FROM ${sql.table('sale_cancellation_operations')} WHERE "idStore" = :store AND "saleId" = :saleId AND "phase" <> 'WITHDRAWN' LIMIT 1`,
      { store: this.storeId, saleId })

    return operation !== undefined
  }

  async setOptOut (clientId: string, optedOut: boolean, actorId: string): Promise<void> {
    const model = SequelizeNotificationOptOutModel.schema(this.schema)

    await this.write(transaction => model.upsert({ clientId, optedOut, updatedBy: actorId, updatedAtMs: Date.now() }, { transaction }))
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

  /** La vista previa y el envío manual comparan con esta misma lectura; `id` desempata avisos del mismo instante. */
  async lastNotice (pCodeRef: string, stageId: string, transaction?: Transaction): Promise<OrderNotification | null> {
    const row = await this.rows.findOne({
      where: { pCodeRef, toStatusId: stageId, status: ['SENDING', 'SENT', 'UNCONFIRMED'] }, attributes: COLUMNS,
      order: [['createdAtMs', 'DESC'], ['id', 'DESC']], raw: true, transaction
    }) as unknown as Row | null

    return row && toNotification(row)
  }

  async addManual (input: Parameters<OrderNotificationsRepository['addManual']>[0]): ReturnType<OrderNotificationsRepository['addManual']> {
    return this.write(async (transaction, tx) => {
      await this.lockOrder(tx, input.pCodeRef)
      const existing = await this.rows.findOne({ where: { dedupeKey: input.dedupeKey }, attributes: COLUMNS, raw: true, transaction }) as unknown as Row | null

      if (existing) return toNotification(existing)
      const sale = await this.sale(input.pCodeRef, transaction)

      if (!sale || (sale.boardStatusId ?? sale.idStatus) !== input.stageId) return null
      if (await this.rows.count({ where: { pCodeRef: input.pCodeRef, status: 'SENDING' }, transaction }) > 0) return 'IN_FLIGHT'
      if (input.seenNoticeId !== undefined) {
        const last = await this.lastNotice(input.pCodeRef, input.stageId, transaction)

        if (last && last.id !== input.seenNoticeId) return 'ALREADY_NOTIFIED'
      }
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

  async expedite (id: string, nowMs: number): Promise<OrderNotification | null> {
    return this.write(async transaction => {
      // Con motivo o intentos ya no está en su margen: adelantar un reintento agotaría los intentos en segundos.
      await this.rows.update({ nextAttemptAtMs: nowMs, updatedAtMs: nowMs }, { where: { id, status: 'PENDING', attempts: 0, reason: null }, transaction })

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

  async deferDue (nowMs: number, retryMs: (ageMs: number) => number, reason: NotificationReason): Promise<string[]> {
    const where = { status: 'PENDING', nextAttemptAtMs: { [Op.lte]: nowMs } }

    return this.write(async transaction => {
      const rows = await this.rows.findAll({ where, attributes: ['pCodeRef', 'reason', 'createdAtMs'], raw: true, transaction }) as unknown as Array<{ pCodeRef: string, reason: string | null, createdAtMs: number | string }>

      if (!rows.length) return []
      const newest = Math.max(...rows.map(row => Number(row.createdAtMs)))

      await this.rows.update({ nextAttemptAtMs: nowMs + retryMs(nowMs - newest), reason, updatedAtMs: nowMs }, { where, transaction })

      // Se repite cada pocos segundos: solo se anuncia lo que se ve distinto.
      return rows.filter(row => row.reason !== reason).map(row => row.pCodeRef)
    })
  }

  async defer (id: string, nextAttemptAtMs: number, nowMs: number): Promise<void> {
    await this.write(transaction => this.transition(id, 'PENDING', { nextAttemptAtMs }, nowMs, transaction))
  }

  /**
   * Con el pedido bloqueado: qué dejó atrás a este aviso, aunque el pedido haya vuelto a la misma
   * etapa. El historial del tablero cubre los movimientos que no registraron aviso. Un automático se
   * compara por número de movimiento; lo demás, por hora, sin contar lo que quedó en el futuro porque
   * se atrasó el reloj del equipo.
   */
  private async supersededBy (row: Row, nowMs: number, transaction: Transaction): Promise<{ status: 'OBSOLETE' | 'SKIPPED', reason: NotificationReason } | null> {
    const createdAtMs = Number(row.createdAtMs)
    const sale = await this.sale(row.pCodeRef, transaction)
    const prefix = `move:${sale?.partitionKey}:`
    const moveNo = row.dedupeKey?.startsWith(prefix) ? Number(row.dedupeKey.slice(prefix.length)) : null

    if (sale) {
      const sql = sequelizeSqlPort(this.storeId, transaction)
      // SQL: el historial del tablero vive en una tabla particionada, sin modelo Sequelize.
      const history = await partitionRouter.forKey(sql, 'sale_board_history', sale.partitionKey)
      const [later] = await sql.query<{ moveNo: number | string }>(`SELECT "moveNo" FROM ${history} WHERE "saleNo" = :saleNo
        AND ${moveNo === null ? '"atMs" > :createdAtMs AND "atMs" <= :nowMs' : '"moveNo" > :moveNo'} LIMIT 1`, { saleNo: sale.saleNo, moveNo, createdAtMs, nowMs })

      if (later) return { status: 'OBSOLETE', reason: 'MOVED' }
    }
    const newer = await this.rows.findOne({
      where: { pCodeRef: row.pCodeRef, id: { [Op.ne]: row.id }, createdAtMs: { [Op.gt]: createdAtMs, [Op.lte]: nowMs }, ...(moveNo === null ? {} : { origin: 'MANUAL' }) }, attributes: ['origin'],
      order: [['createdAtMs', 'DESC']], raw: true, transaction
    }) as unknown as Pick<Row, 'origin'> | null

    if (!newer) return null

    return newer.origin === 'MANUAL' ? { status: 'SKIPPED', reason: 'REPLACED' } : { status: 'OBSOLETE', reason: 'MOVED' }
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
      const row = await this.rows.findOne({ where: { id, status: 'PENDING' }, attributes: [...COLUMNS, 'dedupeKey', 'message'], raw: true, transaction }) as unknown as Row | null

      if (!row) return { kind: 'BUSY' }
      const close = async (status: NotificationStatus, reason: NotificationReason): Promise<ClaimResult> => {
        if (!await this.transition(id, 'PENDING', { status, reason, message: null, processedAtMs: nowMs }, nowMs, transaction)) return { kind: 'BUSY' }

        return { kind: 'CLOSED', notification: { ...toNotification(row), status, reason, processedAtMs: nowMs } }
      }
      const [order, settings] = [await this.order(row.pCodeRef, transaction), await readSettings(this.schema, transaction)]
      const stage = settings.stages.find(item => item.statusId === row.toStatusId)
      const stale = staleness({
        origin: row.origin, automationEnabled: settings.enabled, stageEnabled: stage?.enabled === true, stageId: row.toStatusId,
        currentStageId: order?.stageId ?? null, orderClosed: refunded || !order || order.closed, ageMs: nowMs - Number(row.createdAtMs)
      })
      const superseded = stale ?? await this.supersededBy(row, nowMs, transaction)

      if (superseded) return close(superseded.status, superseded.reason)
      const { recipient, stageName } = order!

      if (recipient.issue || !recipient.phone) return close('SKIPPED', recipient.issue ?? 'NO_PHONE')

      const attempts = Number(row.attempts) + 1
      const message = row.message ?? renderTemplate(stage?.template ?? defaultTemplate(stageName ?? ''), {
        nombre_cliente: recipient.name, codigo_pedido: row.pCodeRef, nombre_comercio: storeName, nombre_etapa: stageName
      })

      // «No avisar» y los ajustes no toman el candado del pedido: pudieron retirarlo tras la relectura.
      if (!await this.transition(id, 'PENDING', { status: 'SENDING', reason: null, attempts, recipientTail: recipient.tail }, nowMs, transaction)) return { kind: 'BUSY' }

      return { kind: 'SEND', phone: recipient.phone, message, attempts, notification: { ...toNotification(row), status: 'SENDING', attempts } }
    })
  }

  async complete (id: string, outcome: Outcome, nowMs: number): Promise<OrderNotification | null> {
    return this.write(async (transaction, tx) => {
      const closed = (status: NotificationStatus, reason: NotificationReason | null) => ({ status, reason, message: null, processedAtMs: nowMs })
      let values: Record<string, unknown> = outcome.status === 'PENDING'
        ? { status: 'PENDING', reason: outcome.reason, nextAttemptAtMs: nowMs + outcome.retryInMs }
        : closed(outcome.status, outcome.reason)

      if (outcome.status === 'PENDING') {
        const sending = await this.one(id, transaction)

        if (sending) await this.lockOrder(tx, sending.pCodeRef)
        // Se relee bloqueada (PostgreSQL): apagar los avisos marca la fila sin tomar el candado del pedido.
        const row = await this.rows.findOne({ where: { id, status: 'SENDING' }, attributes: [...COLUMNS, 'dedupeKey'], raw: true, transaction, lock: transaction.LOCK.UPDATE }) as unknown as Row | null
        const superseded = row && await this.supersededBy(row, nowMs, transaction)

        if (superseded) values = closed(superseded.status, superseded.reason)
        else if (row?.reason === 'SETTINGS_OFF') values = closed('SKIPPED', 'SETTINGS_OFF')
      }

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
