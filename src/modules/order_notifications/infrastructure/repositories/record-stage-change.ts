import { randomUUID } from 'node:crypto'

import { partitionRouter } from '@modules/partitioning/main/partition-catalog'
import type { SqlPort } from '@shared/infrastructure/persistence/partitioning'
import { LogDanger } from '@shared/utils/logger.utils'
import { getTenantName } from '@shared/utils/tenant.utils'
import type { Transaction } from 'sequelize'

import { decide, GRACE_MS } from '../../domain/notification-policy'
import type { OrderNotification } from '../../domain/order-notifications.ports'
import { SequelizeNotificationStageModel, SequelizeOrderNotificationModel } from '../db/sequelize/models/sequelize-order-notification.models'
import { isMissingTable } from '../missing-table'
import { recipientOf } from './recipient'
import { readSettings, toNotification } from './sequelize-order-notifications.repository'

export interface StageChange {
  pCodeRef: string
  saleNo: number
  partitionKey: string
  fromStatusId: string
  toStatusId: string
  toStatusName: string
  /** False al volver a una columna financiera. */
  operational: boolean
  actorId: string
  atMs: number
}

/**
 * Registra la intención de aviso en la MISMA transacción del cambio de etapa: se confirman o se
 * descartan juntas, también si el proceso muere. Un fallo aquí se deshace hasta el SAVEPOINT y
 * nunca impide mover el pedido.
 */
export async function recordStageChange (storeId: string, sql: SqlPort, transaction: Transaction, change: StageChange): Promise<OrderNotification | null> {
  await sql.exec('SAVEPOINT order_notification')
  try {
    const notification = await record(getTenantName(storeId), sql, transaction, change)

    await sql.exec('RELEASE SAVEPOINT order_notification')

    return notification
  } catch (error) {
    await sql.exec('ROLLBACK TO SAVEPOINT order_notification')
    await sql.exec('RELEASE SAVEPOINT order_notification')
    const message = error instanceof Error ? error.message : String(error)

    // Comercio aún sin migrar: equivale a no tener avisos.
    if (!isMissingTable(error)) LogDanger(`[order-notifications] no se registró el aviso de ${change.pCodeRef} en ${storeId}: ${message}`)

    return null
  }
}

async function record (schema: string, sql: SqlPort, transaction: Transaction, change: StageChange): Promise<OrderNotification | null> {
  const settings = await readSettings(schema, transaction)

  if (!settings.configured) return null
  const rows = SequelizeOrderNotificationModel.schema(schema)

  // El pedido ya no está donde decía el aviso pendiente.
  await rows.update({ status: 'OBSOLETE', reason: 'MOVED', message: null, updatedAtMs: change.atMs, processedAtMs: change.atMs },
    { where: { pCodeRef: change.pCodeRef, status: 'PENDING' }, transaction })

  const stageEnabled = change.operational && settings.stages.some(stage => stage.statusId === change.toStatusId && stage.enabled)

  if (!settings.enabled || !stageEnabled) return null
  const recipient = await recipientOf(sql, schema, change, transaction)
  const decision = decide({ origin: 'AUTO', automationEnabled: settings.enabled, stageEnabled, contactIssue: recipient.issue })

  if (decision.action === 'NONE') return null

  // La fila del historial que escribió este movimiento es su identidad: con la venta bloqueada, la última.
  // SQL: tabla particionada, sin modelo Sequelize.
  const history = await partitionRouter.forKey(sql, 'sale_board_history', change.partitionKey)
  const [{ moveNo }] = await sql.query<{ moveNo: number | string }>(`SELECT MAX("moveNo") AS "moveNo" FROM ${history} WHERE "saleNo" = :saleNo`, { saleNo: change.saleNo })
  const skipped = decision.action === 'SKIP'
  const row = {
    id: randomUUID(), dedupeKey: `move:${change.partitionKey}:${Number(moveNo)}`, pCodeRef: change.pCodeRef,
    fromStatusId: change.fromStatusId, toStatusId: change.toStatusId, stageName: change.toStatusName.slice(0, 80), actorId: change.actorId,
    origin: 'AUTO' as const, status: skipped ? 'SKIPPED' as const : 'PENDING' as const, reason: skipped ? decision.reason : null, attempts: 0,
    recipientTail: recipient.tail, message: null, createdAtMs: change.atMs, nextAttemptAtMs: change.atMs + GRACE_MS, updatedAtMs: change.atMs,
    processedAtMs: skipped ? change.atMs : null
  }

  await rows.create(row, { transaction })

  return toNotification(row)
}

/**
 * Etapa eliminada: deja de avisar, pero conserva su mensaje (el tablero puede recuperarla con el
 * mismo id y no debe volver a escribir a los clientes sin que alguien lo active).
 */
export async function silenceRemovedStage (storeId: string, tx: Pick<SqlPort, 'exec'> & { transaction?: unknown }, statusId: string): Promise<void> {
  await tx.exec('SAVEPOINT order_notification_stage')
  try {
    await SequelizeNotificationStageModel.schema(getTenantName(storeId))
      .update({ enabled: false, updatedAtMs: Date.now() }, { where: { statusId }, transaction: tx.transaction as Transaction })
    await tx.exec('RELEASE SAVEPOINT order_notification_stage')
  } catch (error) {
    await tx.exec('ROLLBACK TO SAVEPOINT order_notification_stage')
    if (!isMissingTable(error)) throw error
  }
}
