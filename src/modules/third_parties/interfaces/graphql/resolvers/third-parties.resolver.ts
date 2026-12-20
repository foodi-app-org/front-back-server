import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import type { GraphQLContext } from '@shared/types/context'

import { ThirdPartiesService } from '../../../application/third-parties.usecases'
import { ThirdPartyError, type TaxProfileFlags, type ThirdParty, type ThirdPartyInput, type ThirdPartySearch } from '../../../domain/third-party'
import { SequelizeThirdPartyRepository } from '../../../infrastructure/repositories/sequelize-third-party.repository'

const service = (storeId: string): ThirdPartiesService => new ThirdPartiesService(new SequelizeThirdPartyRepository(storeId))

/** Errores de negocio → payload con código; el resto sube como error del servidor. */
async function guard<T extends object> (empty: T, run: () => Promise<T>): Promise<T & { success: boolean, message: string | null, code: string | null }> {
  try {
    return { success: true, message: null, code: null, ...(await run()) }
  } catch (error) {
    if (error instanceof ThirdPartyError) return { ...empty, success: false, message: error.message, code: error.code }
    throw error
  }
}

const notFound = (): never => { throw new ThirdPartyError('THIRD_PARTY_NOT_FOUND', 'El tercero no existe') }

export const thirdPartiesResolvers = {
  Query: {
    thirdParties: async (_: unknown, args: ThirdPartySearch, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)
      return await guard({ items: [], total: 0, activeTotal: 0, archivedTotal: 0 }, async () => await service(storeId).search(args))
    },
    thirdParty: async (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)
      return await guard<{ thirdParty: ThirdParty | null }>({ thirdParty: null }, async () => ({ thirdParty: await service(storeId).get(args.id) ?? notFound() }))
    },
    thirdPartyTaxProfiles: async (_: unknown, args: { thirdPartyId: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)
      return await guard({ profiles: [] }, async () => ({ profiles: await service(storeId).profiles(args.thirdPartyId) }))
    }
  },
  Mutation: {
    createThirdParty: async (_: unknown, args: { input: ThirdPartyInput, profile?: Partial<TaxProfileFlags> & { validFrom?: string | null } | null }, context: GraphQLContext) => {
      const actor = sessionActor(context)
      return await guard<{ thirdParty: ThirdParty | null }>({ thirdParty: null }, async () => ({ thirdParty: await service(actor.storeId).create(args.input, args.profile ?? null, actor.id) }))
    },
    updateThirdParty: async (_: unknown, args: { id: string, input: ThirdPartyInput }, context: GraphQLContext) => {
      const actor = sessionActor(context)
      return await guard<{ thirdParty: ThirdParty | null }>({ thirdParty: null }, async () => ({ thirdParty: await service(actor.storeId).update(args.id, args.input, actor.id) }))
    },
    archiveThirdParty: async (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const actor = sessionActor(context)
      return await guard<{ thirdParty: ThirdParty | null }>({ thirdParty: null }, async () => ({ thirdParty: await service(actor.storeId).archive(args.id, actor.id) }))
    },
    restoreThirdParty: async (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const actor = sessionActor(context)
      return await guard<{ thirdParty: ThirdParty | null }>({ thirdParty: null }, async () => ({ thirdParty: await service(actor.storeId).restore(args.id, actor.id) }))
    },
    scheduleThirdPartyTaxProfile: async (_: unknown, args: { thirdPartyId: string, input: TaxProfileFlags & { validFrom: string, reason: string } }, context: GraphQLContext) => {
      const actor = sessionActor(context)
      return await guard({ profiles: [] }, async () => ({ profiles: await service(actor.storeId).scheduleProfile(args.thirdPartyId, args.input, actor.id) }))
    }
  }
}
