import { GraphQLContext } from '@shared/types/context'

import { StoreSetupServices } from '../../main/store-setup.factory'

export const storeSetupResolvers = {
  Query: {
    storeSetupStatus: (_: unknown, __: unknown, context: GraphQLContext) =>
      StoreSetupServices.status.execute(context?.restaurant ?? '')
  },
  Mutation: {
    // Own mutation (settings:update): upsertConfiguration reserves STORE scope to the owner.
    dismissStoreSetup: async (_: unknown, __: unknown, context: GraphQLContext) => {
      try {
        return await StoreSetupServices.dismiss.execute(context?.restaurant ?? '', context?.User?.id ?? '')
      } catch (error) {
        console.error('dismissStoreSetup:', error)
        return { success: false, message: error instanceof Error ? error.message : 'No fue posible guardar la preferencia' }
      }
    },
    setStoreUsesRecipes: async (_: unknown, args: { value: boolean }, context: GraphQLContext) => {
      try {
        return await StoreSetupServices.setUsesRecipes.execute(context?.restaurant ?? '', context?.User?.id ?? '', args.value)
      } catch (error) {
        console.error('setStoreUsesRecipes:', error)
        return { success: false, message: error instanceof Error ? error.message : 'No fue posible guardar la preferencia' }
      }
    }
  }
}
