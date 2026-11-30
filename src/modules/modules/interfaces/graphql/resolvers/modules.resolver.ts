import { GraphQLResolveInfo } from 'graphql'

import { hasPermission } from '../../../../../shared/infrastructure/authorization/permission-catalog'
import { GraphQLContext } from '../../../../../shared/types/context'
import { LogDanger } from '../../../../../shared/utils/logger.utils'
import { UpdateModuleOrderItemDTO } from '../../../application/use-cases/update-module-order.usecase'
import { ModuleServicesFactory, SubmoduleServicesFactory } from '../../../infrastructure/services/'

type ViewRecord = { view?: string | null, dataValues?: { view?: string | null } }

const viewOf = (item: ViewRecord): string => {
  return String(item?.dataValues?.view ?? item?.view ?? '').trim().toLowerCase()
}

/** Menu entries are visible only with `read` on their view (deny by default). */
const canRead = (context: GraphQLContext, item: ViewRecord): boolean => {
  const permissions = context.access?.permissions
  return Boolean(permissions) && hasPermission(permissions!, viewOf(item), 'read')
}

interface UpdateModuleOrderArgs {
  input: UpdateModuleOrderItemDTO[]
}

export const modulesResolvers = {
  Type: {
    Module: {
      subModules: async (parent: { dataValues: { mId: string } }, _args: Record<string, unknown>, context: GraphQLContext) => {
        // A broken submodule row must not take down the whole menu: log it and
        // return the module without submodules instead of failing the query.
        try {
          const services = SubmoduleServicesFactory(context?.restaurant ?? '')
          const subModules = await services.getAll.execute(parent.dataValues.mId)
          return (subModules ?? []).filter(subModule => canRead(context, subModule as ViewRecord))
        } catch (error) {
          LogDanger(`subModules of module ${parent?.dataValues?.mId}: ${error instanceof Error ? error.message : String(error)}`)
          return []
        }
      }
    }
  },
  Query: {
    modules: async (_: GraphQLResolveInfo, _args: { id: string }, context: GraphQLContext) => {

      const services = ModuleServicesFactory(context?.restaurant ?? '')
      const modules = await services.getAll.execute()

      if (context.access?.isOwner) return modules

      const subServices = SubmoduleServicesFactory(context?.restaurant ?? '')
      const visible: typeof modules = []

      for (const module of modules ?? []) {
        if (canRead(context, module as ViewRecord)) {
          visible.push(module)
          continue
        }

        const mId = (module as { dataValues?: { mId?: string } })?.dataValues?.mId
        const subModules = mId ? await subServices.getAll.execute(mId) : []

        if ((subModules ?? []).some(subModule => canRead(context, subModule as ViewRecord))) {
          visible.push(module)
        }
      }

      return visible
    }
  },
  Mutation: {
    /**
     * Persists the user-defined ordering of modules for the current tenant.
     */
    updateModuleOrder: async (
      _: GraphQLResolveInfo,
      { input }: UpdateModuleOrderArgs,
      context: GraphQLContext
    ) => {
      const services = ModuleServicesFactory(context?.restaurant ?? '')
      return await services.updateOrder.execute(input)
    }
  }
}
