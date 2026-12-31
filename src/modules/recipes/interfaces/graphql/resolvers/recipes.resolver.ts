import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { hasPermission } from '@shared/infrastructure/authorization/permission-catalog'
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

/** Leer el catálogo no da costos: los ve quien edita productos o quien ya los ve en compras, inventario o finanzas. */
const COST_GRANTS = [['products', 'create'], ['products', 'update'], ['purchases', 'read'], ['inventory', 'read'], ['finance', 'read']] as const
const seesCosts = ({ access }: GraphQLContext): boolean =>
  Boolean(access && (access.isOwner || COST_GRANTS.some(([view, action]) => hasPermission(access.permissions, view, action))))
const withoutCosts = (recipe: RecipeView): RecipeView =>
  ({ ...recipe, cost: null, lines: recipe.lines.map(line => ({ ...line, unitCost: null, cost: null })) })

/** F13: recetas versionadas. Políticas en operation-policies.ts. */
export const recipesResolvers = {
  Query: {
    productRecipe: async (_: unknown, args: { productId: string }, context: GraphQLContext) => {
      const recipe = await new SequelizeRecipeRepository(sessionActor(context).storeId).get(String(args.productId))

      return recipe && !seesCosts(context) ? withoutCosts(recipe) : recipe
    }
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
