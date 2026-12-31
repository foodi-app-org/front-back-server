import { recordStageChange } from '@modules/order_notifications/infrastructure/repositories/record-stage-change'
import { assertWorkflowTransition, WorkflowError } from '@modules/order_workflow/domain/workflow'
import { SequelizeOrderWorkflowRepository } from '@modules/order_workflow/infrastructure/repositories/sequelize-order-workflow.repository'
import { settleSale } from '@modules/sales/domain/sale-settlement'
import { SequelizeSalesFactsRepository } from '@modules/sales/infrastructure/repositories/sequelize-sales-facts.repository'

import { getTenantName } from '../../../../shared/utils/tenant.utils'
import { MoveOrderBoardStatusUseCase } from '../../application/use-cases/move_order_board_status.usecase'
import { OrderBoardError } from '../../domain/repositories/order-board.repository'
import { SequelizeOrderBoardRepository } from '../repositories/sequelize-order-board.repository'

export function createOrderBoardService(authenticatedStoreId: string) {
  const facts = new SequelizeSalesFactsRepository(authenticatedStoreId)
  const workflows = new SequelizeOrderWorkflowRepository(authenticatedStoreId)

  // Never pass a client-provided tenant name to the factory.
  return new MoveOrderBoardStatusUseCase(
    new SequelizeOrderBoardRepository(getTenantName(authenticatedStoreId), async pCodeRef => {
      const [sale] = await facts.byReferences([pCodeRef])

      return sale ? settleSale(sale).state === 'FULLY_REFUNDED' : false
    }, async () => {
      const workflow = await workflows.get()

      return (from, to) => {
        try {
          assertWorkflowTransition(workflow, from, to)
        } catch (error) {
          if (error instanceof WorkflowError && (error.code === 'WORKFLOW_STATUS_LOCKED' || error.code === 'WORKFLOW_TRANSITION_NOT_ALLOWED')) {
            throw new OrderBoardError(error.code, error.message)
          }
          throw error
        }
      }
    }, (change, sql, transaction) => recordStageChange(authenticatedStoreId, sql, transaction, change))
  )
}
