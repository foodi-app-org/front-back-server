import { getAuthenticatedUserId } from '@modules/app_configurations/interfaces/graphql/resolvers/app-configuration.resolver'
import { GraphQLContext } from '@shared/types/context'
import { LogDanger } from '@shared/utils/logger.utils'

import {
 StoreLegalProfileUpdateInput, StoreLegalProfileView, StoreTaxProfileVersion, StoreTaxProfileVersionView
} from '../../../domain/entities/store-legal-profile.entity'
import { MerchantLegalServices } from '../../../infrastructure/services'

interface EconomicActivitiesArgs {
  search?: string | null
}

const toDate = (value: Date | string) => new Date(value).toISOString()
/**
 * N17: igual que registerSalesStore: el rechazo de negocio (LegalProfileError) llega con su mensaje;
 * un error inesperado (BD, lock, Sequelize) se registra y el cliente recibe un mensaje genérico.
 */
const failureMessage = (error: unknown, operation: string, idStore: string | null | undefined, fallback: string): string => {
  if (error instanceof Error && error.name === 'LegalProfileError') return error.message
  LogDanger(`[merchant_legal] ${operation} store=${idStore ?? ''}: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`)

  return fallback
}

export const merchantLegalResolvers = {
  Query: {
    economicActivities: (_: unknown, { search }: EconomicActivitiesArgs) =>
      MerchantLegalServices.getEconomicActivities.execute(search),
    /** Política OWNER en operation-policies; la tienda sale del contexto, nunca del cliente. */
    storeLegalProfile: async (_: unknown, __: unknown, context: GraphQLContext) => {
      if (!context.restaurant) return null

      return MerchantLegalServices.getStoreLegalProfile.execute(context.restaurant)
    }
  },
  StoreLegalProfileView: {
    tradeName: (view: StoreLegalProfileView) => view.current.tradeName ?? null,
    taxRegime: (view: StoreLegalProfileView) => view.current.taxRegime,
    isFranchise: (view: StoreLegalProfileView) => view.current.isFranchise === true,
    incResponsible: (view: StoreLegalProfileView) => typeof view.current.incResponsible === 'boolean' ? view.current.incResponsible : null,
    vatResponsible: (view: StoreLegalProfileView) => typeof view.current.vatResponsible === 'boolean' ? view.current.vatResponsible : null,
    exemptProducer: (view: StoreLegalProfileView) => typeof view.current.exemptProducer === 'boolean' ? view.current.exemptProducer : null
  },
  Mutation: {
    /** R4.02: política OWNER en operation-policies; la tienda sale del contexto, nunca del cliente. */
    updateStoreLegalProfile: async (_: unknown, { input }: { input: StoreLegalProfileUpdateInput }, context: GraphQLContext) => {
      try {
        const { version, supersededCount } = await MerchantLegalServices.updateStoreLegalProfile.execute(context.restaurant ?? '', getAuthenticatedUserId(context), input)

        return { success: true, message: 'Perfil fiscal actualizado', version, supersededCount }
      } catch (error) {
        return { success: false, message: failureMessage(error, 'updateStoreLegalProfile', context.restaurant, 'No se pudo actualizar el perfil fiscal'), version: null, supersededCount: 0 }
      }
    },
    /** H5: política OWNER; solo cancela programadas pendientes de la tienda del contexto. */
    cancelScheduledTaxProfileVersion: async (_: unknown, { stpvId }: { stpvId: string }, context: GraphQLContext) => {
      try {
        const version = await MerchantLegalServices.updateStoreLegalProfile.cancelScheduled(context.restaurant ?? '', stpvId)

        return { success: true, message: 'Cambio programado cancelado', version, supersededCount: 0 }
      } catch (error) {
        return { success: false, message: failureMessage(error, 'cancelScheduledTaxProfileVersion', context.restaurant, 'No se pudo cancelar el cambio programado'), version: null, supersededCount: 0 }
      }
    }
  },
  StoreTaxProfileVersion: {
    effectiveFrom: (version: StoreTaxProfileVersion) => toDate(version.effectiveFrom),
    taxRegime: (version: StoreTaxProfileVersion) => version.snapshot.taxRegime,
    isFranchise: (version: StoreTaxProfileVersion) => version.snapshot.isFranchise === true,
    tradeName: (version: StoreTaxProfileVersion) => version.snapshot.tradeName ?? null,
    incResponsible: (version: StoreTaxProfileVersion) => typeof version.snapshot.incResponsible === 'boolean' ? version.snapshot.incResponsible : null,
    vatResponsible: (version: StoreTaxProfileVersion) => typeof version.snapshot.vatResponsible === 'boolean' ? version.snapshot.vatResponsible : null,
    exemptProducer: (version: StoreTaxProfileVersion) => typeof version.snapshot.exemptProducer === 'boolean' ? version.snapshot.exemptProducer : null,
    previousTaxRegime: (version: StoreTaxProfileVersion) => version.previousSnapshot?.taxRegime ?? null,
    status: (version: Partial<StoreTaxProfileVersionView>) => version.status ?? null,
    createdAt: (version: StoreTaxProfileVersion) => version.createdAt ? toDate(version.createdAt) : null
  }
}
