import { loadStoreTimezoneSetting } from '@modules/app_configurations/infrastructure/store-timezone.reader'
import { authorizedCash, cashEnabled, sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { DashboardFilterError, normalizeDashboardFilter, type RawDashboardFilterInput } from '@modules/dashboard_commercial/application/filters.validator'
import { boardColumnOf } from '@modules/status_order/domain/services/order-board-policy'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { ContextValidator } from '@shared/utils/context-validator'
import { GraphQLError } from 'graphql'

import { GraphQLContext } from '../../../../../shared/types/context'
import type { IndicatorsAsOf } from '../../../application/use-cases/get-sales-indicators.usecase'
import { buildFinancialActivity } from '../../../domain/financial-activity'
import { type SaleSettlement, settleSale } from '../../../domain/sale-settlement'
import type { SalesIndicators } from '../../../domain/sales-indicators'
import { SalesServicesFactory } from '../../../infrastructure/services'

const storeOf = (context: GraphQLContext): string => {
  const idStore = new ContextValidator(context).validateUserSession()

  if (!idStore) throw new GraphQLError('Comercio no autorizado', { extensions: { code: 'FORBIDDEN' } })

  return String(idStore)
}

/** N6 (D8): "hoy" y los rangos de los indicadores cortan el día en la zona del comercio, como el dashboard. */
export const rangeOf = async (idStore: string, filter?: RawDashboardFilterInput | null) => {
  const storeTimezone = await loadStoreTimezoneSetting(idStore)

  try {
    return normalizeDashboardFilter(filter ?? { preset: 'day' }, storeTimezone)
  } catch (error) {
    if (error instanceof DashboardFilterError) throw new GraphQLError(error.message, { extensions: { code: 'BAD_USER_INPUT' } })
    throw error
  }
}

const toGraphQL = (value: SalesIndicators & { cutoff: string }) => Object.fromEntries(
  Object.entries(value).map(([key, field]) => [key, typeof field === 'bigint' ? field.toString() : field]))
const settlementDto = (s: SaleSettlement) => ({
  state: s.state,
  refundPending: s.refundPending,
  originalMinor: s.originalMinor.toString(),
  confirmedRefundMinor: s.confirmedRefundMinor.toString(),
  pendingRefundMinor: s.pendingRefundMinor.toString(),
  netMinor: s.netMinor.toString(),
  returnedUnits: s.returnedUnits,
  lastRefundAt: s.lastRefundAt
})

/**
 * Per-request batch: every StoreOrders.settlement in one response is resolved
 * with a single query instead of one per order.
 */
type SaleView = { settlement: SaleSettlement; soldUnits: number; corrected: boolean }
type Batch = { refs: Set<string>; closed: boolean; result: Promise<Map<string, SaleView>> }
const batches = new WeakMap<object, Map<string, Batch>>()
const loadSale = async (context: GraphQLContext, idStore: string, reference: string): Promise<SaleView | null> => {
  const perRequest = batches.get(context) ?? new Map<string, Batch>()

  batches.set(context, perRequest)
  let batch = perRequest.get(idStore)

  if (!batch || batch.closed) {
    const refs = new Set<string>()
    const next: Batch = {
      refs,
      closed: false,
      // Wait one macrotask so every sibling field of the response joins this batch.
      result: new Promise(resolve => setTimeout(resolve, 0)).then(async () => {
        next.closed = true
        const facts = await SalesServicesFactory(idStore).facts.byReferences([...refs])

        return new Map(facts.map(f => [f.saleReference, { settlement: settleSale(f), soldUnits: f.soldUnits, corrected: f.corrected === true }]))
      })
    }

    perRequest.set(idStore, next)
    batch = next
  }
  batch.refs.add(reference)

  return (await batch.result).get(reference) ?? null
}
const loadSettlement = async (context: GraphQLContext, idStore: string, reference: string): Promise<SaleSettlement | null> =>
  (await loadSale(context, idStore, reference))?.settlement ?? null

export const salesResolvers = {
  Type: {
    StoreOrders: {
      settlement: async (parent: { pCodeRef?: string | null; idStore?: string | null }, _: unknown, context: GraphQLContext) => {
        if (!parent?.pCodeRef) return null
        const idStore = storeOf(context)

        if (parent.idStore && parent.idStore !== idStore) return null
        const settlement = await loadSettlement(context, idStore, parent.pCodeRef)

        return settlement ? settlementDto(settlement) : null
      },
      /** Units sold (sum of line quantities), from the same batch as `settlement`: no extra query per order. */
      itemsCount: async (parent: { pCodeRef?: string | null; idStore?: string | null }, _: unknown, context: GraphQLContext) => {
        if (!parent?.pCodeRef) return null
        const idStore = storeOf(context)

        if (parent.idStore && parent.idStore !== idStore) return null

        return (await loadSale(context, idStore, parent.pCodeRef))?.soldUnits ?? null
      },
      /** The backend decides the board column; the client only renders it. */
      boardColumnId: async (parent: { pCodeRef?: string | null; idStore?: string | null; idStatus?: string | null; boardStatusId?: string | null },
        _: unknown, context: GraphQLContext) => {
        const idStore = storeOf(context)

        if (parent.idStore && parent.idStore !== idStore) return null
        const sale = parent.pCodeRef ? await loadSale(context, idStore, parent.pCodeRef) : null

        return boardColumnOf(parent, sale?.settlement.state === 'FULLY_REFUNDED', sale?.corrected)
      }
    }
  },
  Query: {
    /** Effective sales created during the store's current business day. */
    getTodaySales: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const idStore = storeOf(context)
      const range = await rangeOf(idStore, { preset: 'day' })

      return (await SalesServicesFactory(idStore).getSalesIndicators.execute(range, 'NOW')).effectiveSalesCount
    },
    /** Net sales of today: gross of today's sales minus refunds confirmed today. */
    getSalesAmountToday: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const idStore = storeOf(context)
      const range = await rangeOf(idStore, { preset: 'day' })
      const { netSalesAmountMinor } = await SalesServicesFactory(idStore).getSalesIndicators.execute(range, 'NOW')

      return { success: true, total: Number(netSalesAmountMinor) / 100, message: 'Sales amount retrieved successfully' }
    },
    getSalesIndicators: async (_: unknown, args: { filter?: RawDashboardFilterInput | null; asOf?: IndicatorsAsOf | null },
      context: GraphQLContext) => {
      const idStore = storeOf(context)
      const filter = await rangeOf(idStore, args.filter)
      const asOf = args.asOf ?? 'NOW'
      const result = await SalesServicesFactory(idStore).getSalesIndicators
        .execute({ startAt: filter.startAt, endAt: filter.endAt }, asOf)

      return { ...toGraphQL(result), startAt: filter.startAt, endAt: filter.endAt, timezone: filter.timezone, asOf }
    }
  },
  Mutation: {
  }
}

const MAX_ACTIVITY = 50
/** Names of the users behind the activity; ids are kept when a user no longer exists. */
const userNames = async (ids: readonly string[]): Promise<Map<string, string>> => {
  const unique = [...new Set(ids.filter(Boolean))]

  if (!unique.length) return new Map()
  const rows = await models.User.schema('public').findAll({ where: { id: unique }, attributes: ['id', 'name', 'email'], raw: true }) as unknown as
    Array<{ id: string; name: string | null; email: string | null }>

  return new Map(rows.map(r => [r.id, r.name || r.email || r.id]))
}

Object.assign(salesResolvers.Query, {
  getFinancialActivity: async (_: unknown, args: { limit?: number | null; saleReference?: string | null }, context: GraphQLContext) => {
    const { storeId } = sessionActor(context)

    // Stores without cash management have no refunds: empty, not an error.
    if (!cashEnabled(storeId)) return []
    authorizedCash(context, 'audit')
    const limit = Math.min(Math.max(Math.trunc(args.limit ?? 20), 1), MAX_ACTIVITY)
    const facts = SalesServicesFactory(storeId).facts
    const reference = args.saleReference?.trim() ? args.saleReference.trim().slice(0, 100) : null
    const [refunds, unpaid] = await Promise.all([facts.recentRefunds(limit, reference), facts.recentUnpaidCancellations(limit, reference)])
    const sales = await facts.bySaleIds(refunds.map(r => r.saleId))
    const items = buildFinancialActivity({ refunds, unpaid, sales, limit })
    const names = await userNames(items.map(i => i.actorId))

    return items.map(i => ({ ...i, amountMinor: i.amountMinor.toString(), actorName: names.get(i.actorId) ?? null }))
  }
})
