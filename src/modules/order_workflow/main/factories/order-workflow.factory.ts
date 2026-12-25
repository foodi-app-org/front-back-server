import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '@shared/utils/tenant.utils'

import { silenceRemovedStage } from '@modules/order_notifications/infrastructure/repositories/record-stage-change'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'

import { ManageOrderStatusesUseCase } from '../../application/use-cases/order-statuses.usecases'
import { GetOrderWorkflowUseCase, SaveOrderWorkflowUseCase, type WorkflowStatusReader } from '../../application/use-cases/order-workflow.usecases'
import type { WorkflowStatus } from '../../domain/workflow'
import { isSystemStatus } from '../../domain/system-statuses'
import { SequelizeOrderWorkflowRepository } from '../../infrastructure/repositories/sequelize-order-workflow.repository'

export const workflowStatusReader = (storeId: string): WorkflowStatusReader => ({
  activeStatuses: async () => (await models.StatusOrderTypes.schema(getTenantName(storeId)).findAll({
    where: { active: true }, attributes: ['idStatus', 'name', 'state', 'priority', 'description', 'color', 'backgroundColor'], raw: true
  })) as unknown as WorkflowStatus[]
})

export function OrderWorkflowFactory (storeId: string) {
  const repository = new SequelizeOrderWorkflowRepository(storeId)

  return {
    repository,
    statuses: workflowStatusReader(storeId),
    get: new GetOrderWorkflowUseCase(repository),
    save: new SaveOrderWorkflowUseCase(repository, workflowStatusReader(storeId)),
    statusesAdmin: new ManageOrderStatusesUseCase(storeId,
      work => new SequelizeCashRepository(storeId).transaction(work), isSystemStatus,
      // Removing a status changes the workflow: bump its version so open editors reload instead of overwriting.
      async tx => {
        await SequelizeOrderWorkflowRepository.lockHead(tx, storeId)
        await tx.exec(`UPDATE ${tx.table('order_workflows')} SET "version"="version"+1 WHERE "idStore"=:store`, { store: storeId })
      },
      (tx, idStatus) => silenceRemovedStage(storeId, tx, idStatus))
  }
}
