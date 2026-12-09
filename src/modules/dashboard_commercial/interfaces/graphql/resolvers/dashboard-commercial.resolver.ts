import { GraphQLError, GraphQLResolveInfo } from 'graphql'

import { GraphQLContext } from '../../../../../shared/types/context'
import { getTenantName } from '../../../../../shared/utils/tenant.utils'
import {
  DashboardFilterError,
  normalizeDashboardFilter,
  RawDashboardFilterInput
} from '../../../application/filters.validator'
import { SequelizeDashboardCommercialRepository } from '../../../infrastructure/repositories/sequelize.dashboard.repository'
import { ContextValidator } from '@shared/utils/context-validator'
import { loadStoreTimezoneSetting } from '@modules/app_configurations/infrastructure/store-timezone.reader'

interface DashboardArgs {
  filter?: RawDashboardFilterInput | null
}

/**
 * Builds a tenant-scoped repository from the GraphQL context.
 * The tenant is derived from the authenticated `restaurant` header, never from
 * a client-supplied id, preserving cross-tenant isolation.
 */
const repositoryFromContext = (idStore?: string): SequelizeDashboardCommercialRepository => {
  return new SequelizeDashboardCommercialRepository(getTenantName(idStore ?? ''))
}

/**
 * Normalizes input and converts validation failures into GraphQL errors.
 */
/** D8: "hoy", la tendencia y los KPI cortan el día en la zona regional del comercio. */
export const resolveFilter = async (args: DashboardArgs, idStore: string) => {
  const storeTimezone = await loadStoreTimezoneSetting(idStore)
  try {
    return normalizeDashboardFilter(args.filter, storeTimezone)
  } catch (error) {
    if (error instanceof DashboardFilterError) {
      throw new GraphQLError(error.message, {
        extensions: { code: 'BAD_USER_INPUT', http: { status: 400 } }
      })
    }
    throw error
  }
}

/**
 * GraphQL resolvers for the commercial dashboard. All queries are read-only,
 * tenant-scoped, and validate their filter input before touching the DB.
 */
export const dashboardCommercialResolvers = {
  Query: {
    getProductSalesByMonth: async (
      _root: GraphQLResolveInfo,
      args: { productId: string, year?: number | null, timezone?: string | null },
      context: GraphQLContext
    ) => {
      const validator = new ContextValidator(context)
      const idStore = validator.validateUserSession()
      const productId = String(args.productId ?? '').trim()
      if (productId === '' || productId.length > 64) { throw new Error('Producto inválido.') }
      const timezone = args.timezone || 'America/Bogota'
      try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }) } catch { throw new Error('Zona horaria inválida.') }
      const current = Number(new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric' }).format(new Date()))
      const year = args.year ?? current
      if (!Number.isInteger(year) || year < 2000 || year > current + 1) { throw new Error('Año inválido.') }
      return repositoryFromContext(String(idStore)).getProductSalesByMonth(productId, year, timezone)
    },

    getDashboardSummary: async (
      _root: GraphQLResolveInfo,
      args: DashboardArgs,
      context: GraphQLContext
    ) => {
      const validator = new ContextValidator(context)
      const idStore = validator.validateUserSession()
      return repositoryFromContext(String(idStore)).getSummary(await resolveFilter(args, String(idStore)))
    },

    getDashboardSalesTrend: async (
      _root: GraphQLResolveInfo,
      args: DashboardArgs,
      context: GraphQLContext
    ) => {
      const validator = new ContextValidator(context)
      const idStore = validator.validateUserSession()
      return repositoryFromContext(String(idStore)).getSalesTrend(await resolveFilter(args, String(idStore)))
    },

    getDashboardSalesByCategory: async (
      _root: GraphQLResolveInfo,
      args: DashboardArgs,
      context: GraphQLContext
    ) => {
      const validator = new ContextValidator(context)
      const idStore = validator.validateUserSession()
      return repositoryFromContext(String(idStore)).getSalesByCategory(await resolveFilter(args, String(idStore)))
    },

    getDashboardTopProducts: async (
      _root: GraphQLResolveInfo,
      args: DashboardArgs,
      context: GraphQLContext
    ) => {
      const validator = new ContextValidator(context)
      const idStore = validator.validateUserSession()
      return repositoryFromContext(String(idStore)).getTopProducts(await resolveFilter(args, String(idStore)))
    },

    getDashboardRecentOrders: async (
      _root: GraphQLResolveInfo,
      args: DashboardArgs,
      context: GraphQLContext
    ) => {
      const validator = new ContextValidator(context)
      const idStore = validator.validateUserSession()
      return repositoryFromContext(String(idStore)).getRecentOrders(await resolveFilter(args, String(idStore)))
    }
  }
}
