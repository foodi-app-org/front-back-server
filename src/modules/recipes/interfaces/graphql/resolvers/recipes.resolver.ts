import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import type { GraphQLContext } from '@shared/types/context'

import { RecipeError, type RecipeLineInput } from '../../../domain/recipe'
import { type RecipeView, SequelizeRecipeRepository } from '../../../infrastructure/recipe.repository'

type Payload = { success: boolean, message: string | null, code: string | null, recipe: RecipeView | null }

async function guard (run: () => Promise<RecipeView | null>): Promise<Payload> {
  try {
    return { success: true, message: null, code: null, recipe: await run() }
  } catch (error) {
    if (error instanceof RecipeError) return { success: false, message: error.message, code: error.code, recipe: null }
    throw error
  }
}

/** F13: recetas versionadas. Políticas en operation-policies.ts. */
export const recipesResolvers = {
  Query: {
    productRecipe: async (_: unknown, args: { productId: string }, context: GraphQLContext) =>
      await new SequelizeRecipeRepository(sessionActor(context).storeId).get(String(args.productId))
  },
  Mutation: {
    saveProductRecipe: async (_: unknown, args: { productId: string, lines: RecipeLineInput[], expectedVersion?: number | null }, context: GraphQLContext) => {
      const actor = sessionActor(context)
      return await guard(async () => await new SequelizeRecipeRepository(actor.storeId).save(String(args.productId), args.lines, actor.id, args.expectedVersion))
    },
    removeProductRecipe: async (_: unknown, args: { productId: string, expectedVersion?: number | null }, context: GraphQLContext) => {
      const repository = new SequelizeRecipeRepository(sessionActor(context).storeId)
      return await guard(async () => {
        if (!await repository.remove(String(args.productId), args.expectedVersion)) throw new RecipeError('RECIPE_NOT_FOUND', 'El plato no tiene receta activa')
        return null
      })
    }
  }
}
