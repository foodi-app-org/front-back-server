import { assertBoardTransitionAllowed } from '../../domain/services/order-board-policy'
import { Transaction } from 'sequelize'

import connect from '../../../../shared/infrastructure/db/sequelize/sequelize.connect'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { sequelizeSqlPort } from '../../../../shared/infrastructure/persistence/partitioning'
import { removeTenantPrefix } from '../../../../shared/utils/tenant.utils'
import { partitionRouter } from '../../../partitioning/main/partition-catalog'
import {
  type MoveOrderBoardCommand, type MoveOrderBoardResult,
  type OrderBoardRepository, OrderBoardError
} from '../../domain/repositories/order-board.repository'

type BoardStatus = { idStatus: string; name: string; state: number }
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
    private readonly prepareWorkflowCheck: () => Promise<WorkflowCheck> = async () => () => undefined) {}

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

      // Domain policy must evaluate the persisted financial status, not the UI's label.
      const financialStatus = await models.StatusOrderTypes.schema(this.tenantSchema).findOne({
        where: { idStatus: originalFinancialStatusId },
        transaction
      })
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

      const changedAt = new Date().toISOString()
      if (fromStatusId === command.toStatusId) {
        return {
          pCodeRef: command.pCodeRef, fromStatusId,
          toStatusId: command.toStatusId, toStatusName: statusType.name,
          changed: false, changedAt
        }
      }

      // The board column is sale state: it lives only in sale_index. updatedAt stays the sale's.
      await sql.exec(`UPDATE ${index} SET "boardStatusId" = :to WHERE "saleId" = :saleId`, { to: command.toStatusId, saleId: order.saleId })
      // Audit in the SAME transaction, in the sale's partition: rollback if this fails.
      const history = await partitionRouter.forKey(sql, 'sale_board_history', order.partitionKey)
      await sql.exec(`INSERT INTO ${history} ("saleNo","fromStatusId","toStatusId","movedBy","atMs") VALUES (:saleNo,:from,:to,:by,:at)`,
        { saleNo: order.saleNo, from: fromStatusId, to: command.toStatusId, by: command.actorId, at: Date.parse(changedAt) })
      return {
        pCodeRef: command.pCodeRef,
        fromStatusId,
        toStatusId: command.toStatusId,
        toStatusName: statusType.name,
        changed: true,
        changedAt
      }
    })
  }
}
