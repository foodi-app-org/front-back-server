import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import type { GraphQLContext } from '@shared/types/context'

import { ThirdPartiesService } from '../../../application/third-parties.usecases'
import {
 type TaxProfileFlags, type ThirdParty, ThirdPartyError, type ThirdPartyInput, type ThirdPartySearch
} from '../../../domain/third-party'
import { SequelizeThirdPartyRepository } from '../../../infrastructure/repositories/sequelize-third-party.repository'

const service = (storeId: string, showAmounts = false): ThirdPartiesService => new ThirdPartiesService(new SequelizeThirdPartyRepository(storeId, undefined, showAmounts))
/** Los saldos con el proveedor son de compras y finanzas: quien solo administra proveedores recibe el aviso sin importes. */
const seesAmounts = ({ rbac }: ReturnType<typeof sessionActor>): boolean =>
  !rbac || rbac.isOwner || ['purchases', 'finance'].some(view => rbac.permissions[view]?.includes('read'))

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
    updateThirdParty: async (_: unknown, args: { id: string, input: ThirdPartyInput, expectedUpdatedAt?: string | null }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await guard<{ thirdParty: ThirdParty | null }>({ thirdParty: null }, async () => ({ thirdParty: await service(actor.storeId, seesAmounts(actor)).update(args.id, args.input, actor.id, args.expectedUpdatedAt) }))
    },
    archiveThirdParty: async (_: unknown, args: { id: string, confirmPending?: boolean | null }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await guard<{ thirdParty: ThirdParty | null }>({ thirdParty: null }, async () => ({ thirdParty: await service(actor.storeId, seesAmounts(actor)).archive(args.id, actor.id, args.confirmPending === true) }))
    },
    restoreThirdParty: async (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await guard<{ thirdParty: ThirdParty | null }>({ thirdParty: null }, async () => ({ thirdParty: await service(actor.storeId).restore(args.id, actor.id) }))
    },
    scheduleThirdPartyTaxProfile: async (_: unknown, args: { thirdPartyId: string, input: TaxProfileFlags & { validFrom: string, reason: string }, correctsVersionId?: string | null }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await guard({ profiles: [] }, async () => ({ profiles: await service(actor.storeId).scheduleProfile(args.thirdPartyId, args.input, actor.id, args.correctsVersionId) }))
    }
  }
}
