import { UserServices } from '@modules/user/main/factories/user-services.factory'
import { GraphQLContext } from '@shared/types/context'

import {
 type BuyerDocumentMode, needsReview, notObligedWarning
} from '../../domain/buyer-document'
import { StoreSetupServices } from '../../main/store-setup.factory'

export const storeSetupResolvers = {
  Query: {
    storeSetupStatus: (_: unknown, __: unknown, context: GraphQLContext) =>
      StoreSetupServices.status.execute(context?.restaurant ?? ''),
    // MEMBER: the checkout reminds every cashier to issue the document in the other system.
    buyerDocument: async (_: unknown, __: unknown, context: GraphQLContext) => {
      if (!context?.restaurant) return null
      const { declaration, declaredAt, declaredBy, signs, electronicInvoicing } = await StoreSetupServices.buyerDocument(context.restaurant)
      const author = declaredBy && context.access?.isOwner ? await UserServices.findById.execute(declaredBy) : null

      return {
        mode: declaration?.mode ?? null,
        statement: declaration?.statement ?? null,
        declaredAt,
        declaredBy: author?.name ?? null,
        needsReview: needsReview(declaration, signs),
        notObligedWarning: notObligedWarning(signs),
        electronicInvoicing
      }
    }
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
    declareBuyerDocument: async (_: unknown, args: { mode: BuyerDocumentMode, acknowledgeWarning?: boolean | null }, context: GraphQLContext) => {
      try {
        return await StoreSetupServices.declareBuyerDocument.execute(context?.restaurant ?? '', context?.User?.id ?? '', args.mode, args.acknowledgeWarning === true)
      } catch (error) {
        console.error('declareBuyerDocument:', error)

        return { success: false, message: error instanceof Error ? error.message : 'No fue posible guardar la declaración', code: null }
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
