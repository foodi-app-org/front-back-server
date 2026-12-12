import { GraphQLError, GraphQLResolveInfo } from 'graphql'

import { GraphQLContext } from '../../../../../shared/types/context'
import { getTenantName } from '../../../../../shared/utils/tenant.utils'
import {
  DashboardFilterError,
  normalizeDashboardFilter,
  RawDashboardFilterInput
} from '../../../application/filters.validator'
import { SequelizeDashboardCommercialRepository } from '../../../infrastructure/repositories/sequelize.dashboard.repository'
import { MetricSelectionError, metricCatalog, resolveMetrics } from '../../../domain/metrics/metric-registry'
import type { MetricDefinition } from '../../../domain/metrics/metric-types'
import type { ProfitabilityDimension, ProfitabilityOrder, SalesTrend } from '../../../domain/types'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import { hasPermission } from '@shared/infrastructure/authorization/permission-catalog'
import { ContextValidator } from '@shared/utils/context-validator'
import { loadStoreTimezoneSetting } from '@modules/app_configurations/infrastructure/store-timezone.reader'

interface DashboardArgs {
  filter?: RawDashboardFilterInput | null
}

interface TrendArgs extends DashboardArgs {
  metrics?: string[] | null
}

interface ProfitabilityArgs extends DashboardArgs {
  dimension: string
  order?: string | null
  limit?: number | null
  offset?: number | null
}

const MAX_METRICS = 40
const PROFIT_ORDERS: readonly ProfitabilityOrder[] = ['PROFIT_DESC', 'PROFIT_ASC', 'MARGIN_ASC', 'MARGIN_DESC']
const DEFAULT_PROFIT_LIMIT = 50
const MAX_PROFIT_LIMIT = 200

const badInput = (message: string): GraphQLError => new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT', http: { status: 400 } } })

/**
 * Valida los ids de métricas contra el registro (el esquema no cambia al agregar una métrica).
 * Los costos, la utilidad y las mermas exigen además leer finanzas (como el estado de resultados);
 * las compras, finanzas o compras. Las ventas e impuestos solo piden el permiso del dashboard.
 */
export const authorizeMetrics = (ids: readonly string[] | null | undefined, context: GraphQLContext): MetricDefinition[] => {
  if (!ids?.length) return []
  if (ids.length > MAX_METRICS || ids.some(id => typeof id !== 'string' || id.length > 64)) throw badInput('Lista de métricas inválida.')
  let definitions: MetricDefinition[]
  try {
    definitions = resolveMetrics(ids)
  } catch (error) {
    if (error instanceof MetricSelectionError) throw badInput(error.message)
    throw error
  }
  const needsFinance = definitions.some(definition => ['COSTS', 'PROFITABILITY', 'LOSSES'].includes(definition.group))
  const needsPurchases = definitions.some(definition => definition.group === 'PURCHASES')
  if (needsFinance) requirePermission(context, 'finance', 'read')
  else if (needsPurchases && !(context.access && (hasPermission(context.access.permissions, 'finance', 'read') || hasPermission(context.access.permissions, 'purchases', 'read')))) {
    requirePermission(context, 'purchases', 'read')
  }

  return definitions
}

/** Completa lo que el esquema declara no nulo cuando no se pidieron métricas (la salida base no cambia). */
export const withMetricDefaults = (trend: SalesTrend): SalesTrend & { metrics: NonNullable<SalesTrend['metrics']>, notes: string[] } => ({
  ...trend,
  points: trend.points.map(point => point.metrics ? point : { ...point, metrics: [] }),
  previousPoints: trend.previousPoints.map(point => point.metrics ? point : { ...point, metrics: [] }),
  metrics: trend.metrics ?? [],
  coverage: trend.coverage ?? null,
  notes: trend.notes ?? []
})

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
      args: TrendArgs,
      context: GraphQLContext
    ) => {
      const validator = new ContextValidator(context)
      const idStore = validator.validateUserSession()
      const definitions = authorizeMetrics(args.metrics, context)
      const trend = await repositoryFromContext(String(idStore)).getSalesTrend(
        await resolveFilter(args, String(idStore)),
        definitions.map(definition => definition.id)
      )

      return withMetricDefaults(trend)
    },

    getDashboardMetricCatalog: (_root: GraphQLResolveInfo, _args: unknown, context: GraphQLContext) => {
      new ContextValidator(context).validateUserSession()

      return metricCatalog().map(({ id, group, unit, label, description, additive, chart, negativeIsBad }) =>
        ({ id, group, unit, label, description, additive, chart, negativeIsBad }))
    },

    getDashboardProfitability: async (
      _root: GraphQLResolveInfo,
      args: ProfitabilityArgs,
      context: GraphQLContext
    ) => {
      const validator = new ContextValidator(context)
      const idStore = validator.validateUserSession()
      requirePermission(context, 'finance', 'read')
      const dimension = String(args.dimension ?? '').toUpperCase()
      if (dimension !== 'PRODUCT' && dimension !== 'CATEGORY') throw badInput('Dimensión inválida: usa PRODUCT o CATEGORY.')
      const order = String(args.order ?? 'PROFIT_DESC').toUpperCase() as ProfitabilityOrder
      if (!PROFIT_ORDERS.includes(order)) throw badInput(`Orden inválido: usa ${PROFIT_ORDERS.join(', ')}.`)
      const limit = Math.min(Math.max(Math.trunc(args.limit ?? DEFAULT_PROFIT_LIMIT), 1), MAX_PROFIT_LIMIT)
      const offset = Math.max(Math.trunc(args.offset ?? 0), 0)

      return await repositoryFromContext(String(idStore)).getProfitability(
        await resolveFilter(args, String(idStore)),
        { dimension: dimension as ProfitabilityDimension, order, limit, offset }
      )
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
