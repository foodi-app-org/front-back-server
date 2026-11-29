import { randomUUID } from 'node:crypto'
import { assertBoardTransitionAllowed } from '../../domain/services/order-board-policy'
import { Transaction } from 'sequelize'

import connect from '../../../../shared/infrastructure/db/sequelize/sequelize.connect'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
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
      // Row-lock serializes concurrent moves for this order.
      const order = await models.StatusOrder.schema(this.tenantSchema).findOne({
        where: { pCodeRef: command.pCodeRef, idStore: command.storeId },
        transaction,
        lock: transaction.LOCK.UPDATE
      })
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

      // Deliberately silent: updatedAt remains the financial sale timestamp.
      await order.update({ boardStatusId: command.toStatusId }, { transaction, silent: true })

      // Persist audit in the SAME transaction: rollback if this fails.
      await db.getQueryInterface().bulkInsert(
        { schema: this.tenantSchema, tableName: 'order_board_status_history' },
        [{
          id: randomUUID(),
          idStore: command.storeId,
          stPId: order.stPId,
          pCodeRef: command.pCodeRef,
          fromStatusId,
          toStatusId: command.toStatusId,
          movedBy: command.actorId,
          createdAt: new Date(changedAt)
        }],
        { transaction }
      )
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
