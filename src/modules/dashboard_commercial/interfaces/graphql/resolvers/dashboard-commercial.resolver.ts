import { GraphQLError, GraphQLResolveInfo } from 'graphql'
import { DEFAULT_STORE_TIMEZONE, loadStoreTimezoneSetting } from '@modules/app_configurations/infrastructure/store-timezone.reader'
import { zoneOffsetMs } from '@shared/domain/zoned-calendar'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import { hasPermission } from '@shared/infrastructure/authorization/permission-catalog'
import { ContextValidator } from '@shared/utils/context-validator'

import { GraphQLContext } from '../../../../../shared/types/context'
import { getTenantName } from '../../../../../shared/utils/tenant.utils'
import {
  DashboardFilterError,
  normalizeDashboardFilter,
  RawDashboardFilterInput
} from '../../../application/filters.validator'
import {
 metricCatalog, MetricSelectionError, resolveMetrics
} from '../../../domain/metrics/metric-registry'
import type { MetricDefinition } from '../../../domain/metrics/metric-types'
import type {
 ProfitabilityDimension, ProfitabilityOrder, SalesTrend
} from '../../../domain/types'
import { lastZonedMonths } from '../../../infrastructure/metrics/product-profitability-trend'
import { SequelizeDashboardCommercialRepository } from '../../../infrastructure/repositories/sequelize.dashboard.repository'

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

/** Días del periodo por defecto del diagnóstico de un producto. */
export const PRODUCT_PROFITABILITY_DAYS = 90
const isoDay = (date: Date): string => date.toISOString().slice(0, 10)

/** Últimos días en fecha civil del comercio (no UTC: en Colombia, después de las 19:00 el día UTC ya es mañana). */
export const defaultProductProfitabilityFilter = (now: Date, timeZone: string | null, days: number = PRODUCT_PROFITABILITY_DAYS): RawDashboardFilterInput => {
  const local = now.getTime() + zoneOffsetMs(now.getTime(), timeZone ?? DEFAULT_STORE_TIMEZONE)

  return { preset: 'custom', from: isoDay(new Date(local - (days - 1) * 86_400_000)), to: isoDay(new Date(local)) }
}

/** Meses de la tendencia de rentabilidad de un producto (por defecto 6, máximo 12: una computación por mes). */
export const PRODUCT_TREND_MONTHS = 6
const MAX_PRODUCT_TREND_MONTHS = 12

/** Días del periodo por defecto de la alerta de productos no rentables. */
export const UNPROFITABLE_DAYS = 30
const DEFAULT_UNPROFITABLE_LIMIT = 10
const MAX_UNPROFITABLE_LIMIT = 100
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
const repositoryFromContext = (idStore?: string): SequelizeDashboardCommercialRepository => new SequelizeDashboardCommercialRepository(getTenantName(idStore ?? ''))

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

    getProductProfitability: async (
      _root: GraphQLResolveInfo,
      args: DashboardArgs & { productId: string },
      context: GraphQLContext
    ) => {
      const validator = new ContextValidator(context)
      const idStore = validator.validateUserSession()

      requirePermission(context, 'finance', 'read')
      const productId = String(args.productId ?? '').trim()

      if (!productId || productId.length > 64) throw badInput('Producto inválido.')
      const filter = args.filter ?? defaultProductProfitabilityFilter(new Date(), await loadStoreTimezoneSetting(String(idStore)))

      return await repositoryFromContext(String(idStore)).getProductProfitability(await resolveFilter({ filter }, String(idStore)), productId)
    },

    getProductOriginProfitability: async (_root: GraphQLResolveInfo, args: DashboardArgs & { productId: string }, context: GraphQLContext) => {
      const idStore = String(new ContextValidator(context).validateUserSession())

      requirePermission(context, 'finance', 'read')
      const productId = String(args.productId ?? '').trim()

      if (!productId || productId.length > 64) throw badInput('Producto inválido.')
      const filter = args.filter ?? defaultProductProfitabilityFilter(new Date(), await loadStoreTimezoneSetting(idStore))

      return await repositoryFromContext(idStore).getProductOriginProfitability(await resolveFilter({ filter }, idStore), productId)
    },

    getProductProfitabilityTrend: async (
      _root: GraphQLResolveInfo,
      args: { productId: string, months?: number | null },
      context: GraphQLContext
    ) => {
      const validator = new ContextValidator(context)
      const idStore = validator.validateUserSession()

      requirePermission(context, 'finance', 'read')
      const productId = String(args.productId ?? '').trim()

      if (!productId || productId.length > 64) throw badInput('Producto inválido.')
      const months = Math.min(Math.max(Math.trunc(args.months ?? PRODUCT_TREND_MONTHS), 1), MAX_PRODUCT_TREND_MONTHS)
      const timeZone = await loadStoreTimezoneSetting(String(idStore)) ?? DEFAULT_STORE_TIMEZONE

      return await repositoryFromContext(String(idStore)).getProductProfitabilityTrend(productId, lastZonedMonths(new Date(), months, timeZone))
    },

    getUnprofitableProducts: async (
      _root: GraphQLResolveInfo,
      args: DashboardArgs & { limit?: number | null },
      context: GraphQLContext
    ) => {
      const validator = new ContextValidator(context)
      const idStore = validator.validateUserSession()

      requirePermission(context, 'finance', 'read')
      const limit = Math.min(Math.max(Math.trunc(args.limit ?? DEFAULT_UNPROFITABLE_LIMIT), 1), MAX_UNPROFITABLE_LIMIT)
      const filter = args.filter ?? defaultProductProfitabilityFilter(new Date(), await loadStoreTimezoneSetting(String(idStore)), UNPROFITABLE_DAYS)

      return await repositoryFromContext(String(idStore)).getUnprofitableProducts(await resolveFilter({ filter }, String(idStore)), limit)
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
