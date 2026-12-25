import { ORDER_STATE_CONCLUDED, ORDER_STATE_REJECTED, assertBoardTransitionAllowed, boardSortOf } from '../../domain/services/order-board-policy'
import { Transaction } from 'sequelize'

import connect from '../../../../shared/infrastructure/db/sequelize/sequelize.connect'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { dbErrorCode } from '../../../../shared/infrastructure/db/sequelize/migrations/lock-retry'
import { sequelizeSqlPort } from '../../../../shared/infrastructure/persistence/partitioning'
import { removeTenantPrefix } from '../../../../shared/utils/tenant.utils'
import { partitionRouter } from '../../../partitioning/main/partition-catalog'
import { BOARD_RANK_MAX_SHIFT, BOARD_RANK_SCALE, rankBetween, rankKeyOf, shiftBelow } from '../../domain/services/order-board-rank'
import {
  type MoveOrderBoardCommand, type MoveOrderBoardResult,
  type OrderBoardRepository, OrderBoardError, type OrderStageChanged
} from '../../domain/repositories/order-board.repository'

type BoardStatus = { idStatus: string; name: string; state: number }
type SqlPort = ReturnType<typeof sequelizeSqlPort>
type IndexRow = { saleId: string, pCodeRef: string, createdAtMs: number | string, boardRank: number | string | null, columnId: string }

const COLUMN = 'COALESCE("boardStatusId", "idStatus")'
const KEY = `COALESCE("boardRank", "createdAtMs" * ${BOARD_RANK_SCALE})`
const ranked = (row: IndexRow) => ({ saleId: String(row.saleId), createdAtMs: Number(row.createdAtMs), boardRank: row.boardRank === null ? null : Number(row.boardRank) })
const positionConflict = () => new OrderBoardError('POSITION_CONFLICT', 'El orden de la columna cambió. Actualiza el tablero e inténtalo de nuevo.')

/**
 * Postgres aborts one of two concurrent moves (deadlock 40P01 / serialization 40001: sale row vs target
 * status row). Nothing was written (rolled back): a retryable conflict, not an internal error.
 */
export const toOrderBoardError = (error: unknown): unknown => {
  const code = dbErrorCode(error)
  return code === '40P01' || code === '40001'
    ? new OrderBoardError('POSITION_CONFLICT', 'Otro movimiento del tablero se cruzó con este. Inténtalo de nuevo.')
    : error
}

/**
 * Key of a card placed between two neighbours of `columnId` (order-board-rank.ts). Null: by date.
 * When the gap ran out, the sales under it are pushed down (bounded) in the same transaction.
 */
async function placeInColumn (sql: SqlPort, index: string, saleId: string, columnId: string, aboveRef: string | null, belowRef: string | null): Promise<number | null> {
  const refs = [aboveRef, belowRef].filter((ref): ref is string => !!ref)
  if (!refs.length) return null
  const rows = await sql.query<IndexRow>(
    `SELECT "saleId","pCodeRef","createdAtMs","boardRank",${COLUMN} AS "columnId" FROM ${index} WHERE "pCodeRef" IN (:refs)`, { refs })
  const neighbour = (ref: string | null) => {
    if (!ref) return null
    const row = rows.find(r => r.pCodeRef === ref)
    if (!row || String(row.columnId) !== columnId || String(row.saleId) === saleId) throw positionConflict()
    return ranked(row)
  }
  const above = neighbour(aboveRef)
  const below = neighbour(belowRef)
  const aboveKey = above ? rankKeyOf(above) : null
  const belowKey = below ? rankKeyOf(below) : null
  if (aboveKey !== null && belowKey !== null && aboveKey < belowKey) throw positionConflict()
  // Tied keys: the read shows the newer first, so `below` created after `above` means inverted neighbours.
  // (saleId, the last tiebreak, is compared only by SQL: its collation is the database's.)
  if (aboveKey !== null && aboveKey === belowKey && below!.createdAtMs > above!.createdAtMs) throw positionConflict()
  const key = rankBetween(aboveKey, belowKey)
  if (key !== undefined) return key

  // No integer left between them: push the sales under the card down, only as far as needed.
  // The chain is what the column shows strictly AFTER `above` (same order as the read: key, createdAt,
  // saleId); sales tied with `above` but shown before it are not pushed under the card.
  const chain = await sql.query<IndexRow>(
    `SELECT "saleId","pCodeRef","createdAtMs","boardRank",${COLUMN} AS "columnId" FROM ${index}
      WHERE ${COLUMN} = :columnId AND "saleId" <> :saleId AND (${KEY} < :aboveKey OR (${KEY} = :aboveKey AND
        ("createdAtMs" < :aboveCreatedAtMs OR ("createdAtMs" = :aboveCreatedAtMs AND "saleId" < :aboveSaleId))))
      ORDER BY ${KEY} DESC, "createdAtMs" DESC, "saleId" DESC LIMIT :limit`,
    { columnId, saleId, aboveKey, aboveCreatedAtMs: above!.createdAtMs, aboveSaleId: above!.saleId, limit: BOARD_RANK_MAX_SHIFT })
  const placed = shiftBelow(aboveKey as number, chain.map(ranked))
  if (!placed) throw positionConflict()
  for (const shifted of placed.shifted) {
    // Only while it is still in this column: a sale moved away concurrently keeps the key of its new column.
    await sql.exec(`UPDATE ${index} SET "boardRank" = :rank WHERE "saleId" = :saleId AND ${COLUMN} = :columnId`,
      { rank: shifted.boardRank, saleId: shifted.saleId, columnId })
  }
  return placed.key
}
/** Runs inside the move's transaction. It must not throw: the move does not depend on it. */
export type StageChangedHook = (change: OrderStageChanged, sql: SqlPort, transaction: Transaction) => Promise<unknown>
export type WorkflowCheck = (from: BoardStatus, to: BoardStatus) => void

/** One instance bound to an authenticated tenant schema. */
export class SequelizeOrderBoardRepository implements OrderBoardRepository {
  /** `isFullyRefunded` reads the sale's financial state (sales module); injected to keep this repository focused. */
  constructor(private readonly tenantSchema: string,
    private readonly isFullyRefunded: (pCodeRef: string) => Promise<boolean> = async () => false,
    /**
     * Store workflow for internal statuses (order_workflow module); absent means free movement.
     * Prepared BEFORE the board transaction so the check never opens a second transaction.
     */
    private readonly prepareWorkflowCheck: () => Promise<WorkflowCheck> = async () => () => undefined,
    /** Other modules' reaction to a column change, atomic with it (order_notifications). */
    private readonly onStageChanged: StageChangedHook | null = null) {}

  async move(command: MoveOrderBoardCommand): Promise<MoveOrderBoardResult> {
    const db = connect()
    const fullyRefunded = await this.isFullyRefunded(command.pCodeRef)
    const workflowCheck = await this.prepareWorkflowCheck()
    return db.transaction(async (transaction: Transaction) => {
      // A write first (SQLite takes the write lock; Postgres locks the row): concurrent moves of this order serialize.
      const sql = sequelizeSqlPort(removeTenantPrefix(this.tenantSchema), transaction)
      const index = sql.table('sale_index')
      await sql.exec(`UPDATE ${index} SET "pCodeRef" = "pCodeRef" WHERE "pCodeRef" = :ref`, { ref: command.pCodeRef })
      const [order] = await sql.query<{ saleId: string, idStatus: string, boardStatusId: string | null, partitionKey: string, saleNo: number }>(
        `SELECT "saleId","idStatus","boardStatusId","partitionKey","saleNo" FROM ${index} WHERE "pCodeRef" = :ref`, { ref: command.pCodeRef })
      if (!order) throw new OrderBoardError('NOT_FOUND', 'No se encontró la orden de este comercio.')

      const originalFinancialStatusId = String(order.idStatus)
      const fromStatusId = order.boardStatusId ?? originalFinancialStatusId
      if (fromStatusId !== command.expectedStatusId) {
        throw new OrderBoardError('STATUS_CONFLICT', 'La orden cambió de estado. Actualiza el tablero para continuar.')
      }

      // Row lock: a concurrent removal of the target status waits (or makes this fail) instead of stranding the order.
      const statusType = await models.StatusOrderTypes.schema(this.tenantSchema).findOne({
        where: { idStatus: command.toStatusId, active: true },
        transaction,
        lock: transaction.LOCK.UPDATE
      })
      if (!statusType) {
        throw new OrderBoardError('STATUS_NOT_FOUND', 'El estado de destino no existe o está inactivo.')
      }

      const changedAt = new Date().toISOString()
      // A column ordered by date has no manual positions: a card dropped there enters by date.
      const manualColumn = boardSortOf(statusType.boardSort) === 'MANUAL'
      const positioned = manualColumn && !!(command.abovePCodeRef || command.belowPCodeRef)

      // Domain policy must evaluate the persisted financial status, not the UI's label.
      const financialStatus = await models.StatusOrderTypes.schema(this.tenantSchema).findOne({
        where: { idStatus: originalFinancialStatusId },
        transaction
      })

      // Same column: only its manual position (cosmetic). Status rules apply to column changes.
      if (fromStatusId === command.toStatusId) {
        if (fullyRefunded) {
          throw new OrderBoardError('SALE_REFUNDED', 'Esta venta fue devuelta por completo; su historial no se modifica desde el tablero.')
        }
        if (!manualColumn && (command.abovePCodeRef || command.belowPCodeRef)) {
          throw new OrderBoardError('DATE_ORDERED_COLUMN', `${statusType.name} se ordena por fecha. Cambia su orden a manual para organizar las tarjetas.`)
        }
        if (positioned && Number(financialStatus?.state) === ORDER_STATE_REJECTED) {
          throw new OrderBoardError('FORBIDDEN_TRANSITION', 'Una orden rechazada no se reordena desde el tablero.')
        }
        if (positioned) {
          const rank = await placeInColumn(sql, index, order.saleId, command.toStatusId, command.abovePCodeRef ?? null, command.belowPCodeRef ?? null)
          await sql.exec(`UPDATE ${index} SET "boardRank" = :rank WHERE "saleId" = :saleId`, { rank, saleId: order.saleId })
        }
        return {
          pCodeRef: command.pCodeRef, fromStatusId,
          toStatusId: command.toStatusId, toStatusName: statusType.name,
          changed: positioned, changedAt
        }
      }

      assertBoardTransitionAllowed(
        originalFinancialStatusId,
        financialStatus?.state,
        command.toStatusId,
        statusType.state,
        fullyRefunded
      )

      // Store workflow between INTERNAL statuses (financial ones were decided above).
      const fromStatus = fromStatusId === originalFinancialStatusId
        ? financialStatus
        : await models.StatusOrderTypes.schema(this.tenantSchema).findOne({ where: { idStatus: fromStatusId }, transaction })
      if (fromStatus) {
        workflowCheck(
          { idStatus: String(fromStatus.idStatus), name: String(fromStatus.name), state: Number(fromStatus.state) },
          { idStatus: String(statusType.idStatus), name: String(statusType.name), state: Number(statusType.state) })
      }

      // The board column is sale state: it lives only in sale_index. updatedAt stays the sale's.
      // A column change without a position resets it (the card enters its new column by date).
      const rank = positioned
        ? await placeInColumn(sql, index, order.saleId, command.toStatusId, command.abovePCodeRef ?? null, command.belowPCodeRef ?? null)
        : null
      await sql.exec(`UPDATE ${index} SET "boardStatusId" = :to, "boardRank" = :rank WHERE "saleId" = :saleId`, { to: command.toStatusId, rank, saleId: order.saleId })
      // Audit in the SAME transaction, in the sale's partition: rollback if this fails.
      const history = await partitionRouter.forKey(sql, 'sale_board_history', order.partitionKey)
      await sql.exec(`INSERT INTO ${history} ("saleNo","fromStatusId","toStatusId","movedBy","atMs") VALUES (:saleNo,:from,:to,:by,:at)`,
        { saleNo: order.saleNo, from: fromStatusId, to: command.toStatusId, by: command.actorId, at: Date.parse(changedAt) })
      let notification: unknown = null
      if (this.onStageChanged) {
        // The sale is locked: its last history row is the one just written.
        const [{ moveNo }] = await sql.query<{ moveNo: number | string }>(`SELECT MAX("moveNo") AS "moveNo" FROM ${history} WHERE "saleNo" = :saleNo`, { saleNo: order.saleNo })
        notification = await this.onStageChanged({
          pCodeRef: command.pCodeRef, saleNo: order.saleNo, partitionKey: order.partitionKey, moveNo: Number(moveNo),
          fromStatusId, toStatusId: command.toStatusId, toStatusName: statusType.name,
          operational: ![ORDER_STATE_CONCLUDED, ORDER_STATE_REJECTED].includes(Number(statusType.state)),
          actorId: command.actorId, atMs: Date.parse(changedAt)
        }, sql, transaction)
      }
      return {
        pCodeRef: command.pCodeRef,
        fromStatusId,
        toStatusId: command.toStatusId,
        toStatusName: statusType.name,
        changed: true,
        changedAt,
        notification
      }
    }).catch((error: unknown) => { throw toOrderBoardError(error) })
  }
}
