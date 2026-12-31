import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import type { UpdateStatusInput } from '@modules/order_workflow/application/use-cases/order-statuses.usecases'
import { WorkflowError } from '@modules/order_workflow/domain/workflow'
import { OrderWorkflowFactory } from '@modules/order_workflow/main/factories/order-workflow.factory'
import { StatusOrderTypesServicesTenantFactory } from '@modules/status_order_types/main/factories/status_order_types.factory'
import { GraphQLError, GraphQLResolveInfo } from 'graphql'

import { GraphQLContext } from '../../../../../shared/types/context'
import { CreateStatusTypeOrderInput } from '../inputs'

export const statusOrderTypesResolvers = {
  Query: {
    getAllOrderStatusTypes: async (_: GraphQLResolveInfo, _args: unknown, context: GraphQLContext) => {
      const { restaurant: idStore } = context
      const services = StatusOrderTypesServicesTenantFactory(idStore ?? '')
      const result = await services.getAll.execute(idStore ?? '')
      // Removed statuses are soft-deleted (active=false) to keep history; they are not offered anymore.
      const data = (result as { data?: Array<{ active?: boolean | number | null }> } | null)?.data

      return Array.isArray(data) ? { ...result, data: data.filter(s => s.active !== false && s.active !== 0) } : result
    }
  },
  Mutation: {
    /** Always INTERNAL (see order_workflow): a store cannot create a financial status. */
    createOrderStatusType: async (_: GraphQLResolveInfo, args: { data: CreateStatusTypeOrderInput }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      try {
        const data = await OrderWorkflowFactory(storeId).statusesAdmin.create(args.data)

        return { success: true, message: 'Estado creado.', data, errors: [] }
      } catch (error) {
        if (error instanceof WorkflowError) return { success: false, message: error.message, data: null, errors: [{ message: error.message, path: ['name'], type: error.code }] }
        throw error
      }
    },
    updateOrderStatusType: async (_: GraphQLResolveInfo, args: { data: UpdateStatusInput }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return asGraphQL(() => OrderWorkflowFactory(storeId).statusesAdmin.update(args.data))
    },
    deleteOrderStatusType: async (_: GraphQLResolveInfo, args: { idStatus: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return asGraphQL(() => OrderWorkflowFactory(storeId).statusesAdmin.remove(args.idStatus))
    },
    updateOrderStatusPriorities: async (_: GraphQLResolveInfo, args: { data: Array<{ idStatus: string; priority: number }> }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      try {
        const data = await OrderWorkflowFactory(storeId).statusesAdmin.reorder(args.data)

        return { success: true, message: 'Orden actualizado.', data, errors: [] }
      } catch (error) {
        if (error instanceof WorkflowError) return { success: false, message: error.message, data: null, errors: [{ message: error.message, path: ['priority'], type: error.code }] }
        throw error
      }
    }
  }
}

/** Business rule violations become client errors with their code; anything else propagates. */
const asGraphQL = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run()
  } catch (error) {
    if (error instanceof WorkflowError) throw new GraphQLError(error.message, { extensions: { code: error.code } })
    throw error
  }
}
