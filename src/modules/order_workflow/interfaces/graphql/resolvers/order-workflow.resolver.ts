import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import type { GraphQLContext } from '@shared/types/context'

import { type SaveOrderWorkflowInput } from '../../../application/use-cases/order-workflow.usecases'
import { isSystemStatus } from '../../../domain/system-statuses'
import {
 type OrderWorkflow, statusCategory, WorkflowError, type WorkflowStatus
} from '../../../domain/workflow'
import { OrderWorkflowFactory } from '../../../main/factories/order-workflow.factory'

type StatusRow = WorkflowStatus & { description?: string | null; color?: string | null; backgroundColor?: string | null; priority?: number | null }

export const workflowView = (workflow: OrderWorkflow, statuses: readonly StatusRow[]) => ({
  enabled: workflow.enabled,
  version: workflow.version,
  transitions: workflow.transitions,
  statuses: [...statuses]
    .sort((a, b) => Number(statusCategory(a.state) === 'FINANCIAL') - Number(statusCategory(b.state) === 'FINANCIAL') ||
      (a.priority ?? a.state) - (b.priority ?? b.state))
    .map(s => ({
      ...s,
      category: statusCategory(s.state),
      custom: !isSystemStatus(s.name),
      locked: workflow.lockedStatusIds.includes(s.idStatus)
    }))
})

export const orderWorkflowResolvers = {
  Query: {
    getOrderWorkflow: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)
      const services = OrderWorkflowFactory(storeId)
      const [workflow, statuses] = await Promise.all([services.get.execute(), services.statuses.activeStatuses()])

      return workflowView(workflow, statuses as StatusRow[])
    }
  },
  Mutation: {
    saveOrderWorkflow: async (_: unknown, args: { input: SaveOrderWorkflowInput }, context: GraphQLContext) => {
      const actor = sessionActor(context)
      const services = OrderWorkflowFactory(actor.storeId)

      try {
        const workflow = await services.save.execute(args.input, actor.id)

        return { success: true, message: 'Flujo guardado.', code: null,
          workflow: workflowView(workflow, await services.statuses.activeStatuses() as StatusRow[]) }
      } catch (error) {
        if (error instanceof WorkflowError) return { success: false, message: error.message, code: error.code, workflow: null }
        throw error
      }
    }
  }
}
