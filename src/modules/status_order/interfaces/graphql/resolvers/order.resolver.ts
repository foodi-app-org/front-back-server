import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { computePersistedSaleTotals, moneyNumber, productMinor } from 'exact-cart-totals'
import { loadStoreTimezone } from '@modules/app_configurations/infrastructure/store-timezone.reader'
import { CashError, requireRule } from '@modules/cash_management/domain/services/cash-money'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { authorizedCash, cashEnabled } from '@modules/cash_management/infrastructure/validators/cash-access'
import { ClientServicesTenantFactory } from '@modules/clients/main/factories/roles-services.factory'
import { readSaleDeliveryTerms } from '@modules/delivery/application/read-sale-delivery-terms'
import { validateQuote } from '@modules/delivery/infrastructure/validators/delivery.validator'
import { saleReceiptDocument } from '@modules/electronic_invoicing/main/sale-receipt-document'
import { LicensingServices } from '@modules/licensing/main/licensing.factory'
import { afterStageChange } from '@modules/order_notifications/interfaces/graphql/after-stage-change'
import { PaymentMethodServicesFactory } from '@modules/payment_method/main/factories'
import { listPaymentEvidence } from '@modules/payments/application/use-cases/register-sale-payment'
import type { SalePayment } from '@modules/payments/domain/entities/sale-payment.entity'
import { saleCashRounding, type SaleCashRoundingView } from '@modules/payments/domain/services/sale-cash-rounding'
import { findAttendantIdentity } from '@modules/payments/interfaces/graphql/resolvers/payment-actor.resolver'
import { publishPendingSalesActivity } from '@modules/pending_sales/infrastructure/realtime/pending-sales-activity'
import { pendingSaleSettlement } from '@modules/pending_sales/main/factories/pending-sales.factory'
import { nonFiscalLegend } from '@modules/pos_print_core/domain/receipt-settings'
import { settleSale } from '@modules/sales/domain/sale-settlement'
import { SalesServicesFactory } from '@modules/sales/infrastructure/services'
import { GetRefundAccounting } from '@modules/sales_refunds/application/read-models/get-refund-accounting'
import { ShoppingCartServicesTenantFactory } from '@modules/shopping/main/factories/shopping.factories'
import { StatusOrderTypesServicesTenantFactory } from '@modules/status_order_types/main/factories/status_order_types.factory'
import { scheduleInventoryFlush } from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'
import { StoreServicesTenantFactory } from '@modules/store/main/factories/store-services.factory'
import { publishTableSaleActivity, settledTableAttendantLoader, tableSessionSettlement } from '@modules/tables/main/factories/table-sessions.factory'
import {
 hasTaxSnapshot, soldLineTax, withPersistedLineTax
} from '@modules/taxes/domain/sale-tax-snapshot'
import { notifyStoreOfSale } from '@modules/whatsapp_sessions/infrastructure/sale-notice'
import { SocketEvents } from '@shared/constants/socket-events'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import { canApproveDiscount, visibilityScope } from '@shared/infrastructure/authorization/visibility-scope'
import { memoPerRequest } from '@shared/infrastructure/graphql/request-memo'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { ContextValidator } from '@shared/utils/context-validator'
import { convertTimezone } from '@shared/utils/convert-time-zone'
import {
 LogDanger, LogInfo, LogWarning
} from '@shared/utils/logger.utils'
import type { Maybe, ResponseSalesStore } from 'generated/graphql'

import { GraphQLError } from 'graphql'

import type { GraphQLContext } from '../../../../../shared/types/context'
import { StoreServicesPublic } from '../../../../store/infrastructure/services'
import { UserServices } from '../../../../user/main/factories/user-services.factory'
import type { RegisterSaleCommand } from '../../../application/register-sale/register-sale.ports'
import type { FinancialSaleRequest } from '../../../application/sale-payment-registration'
import {
 GetSalesBoardUseCase, SalesBoardError, type SalesBoardInput
} from '../../../application/use-cases/get-sales-board.usecase'
import { salesOf } from '../../../domain/ports/sale-records.port'
import { OrderBoardError } from '../../../domain/repositories/order-board.repository'
import {
 BOARD_SORT_MODES, type BoardStatusRow,
buildBoardColumns
} from '../../../domain/services/order-board-policy'
import { sqlSalesBoardReader } from '../../../infrastructure/persistence/sale-board.query'
import { readSaleTaxSummary, saleTaxSummaryLoader } from '../../../infrastructure/queries/sale-tax-summary'
import { StatusOrderServicesTenantFactory } from '../../../infrastructure/services'
import { createOrderBoardService } from '../../../infrastructure/services/order-board.factory'
import { RegisterSaleFactory } from '../../../main/factories/register-sale.factory'
import type { RegisterSalesStoreInput } from '../inputs'
import { mapLegacyTotals, mapSaleFinancials } from '../mappers/sale-financials.mapper'

/** Board columns of the store in display order (status columns + derived REFUNDED and CORRECTED). */
const loadBoardColumns = async (storeId: string) => {
  const [rows, workflow] = await Promise.all([
    models.StatusOrderTypes.schema(getTenantName(storeId)).findAll({ where: { active: true }, raw: true }) as unknown as Promise<BoardStatusRow[]>,
    new SequelizeOrderWorkflowRepository(storeId).get()
  ])

  return buildBoardColumns(rows, workflow)
}

import { SequelizeOrderWorkflowRepository } from '@modules/order_workflow/infrastructure/repositories/sequelize-order-workflow.repository'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '@shared/utils/tenant.utils'
import { Op } from 'sequelize'

import { OrderBoardHistoryError } from '../../../domain/repositories/order-board-history.repository'
import { createOrderBoardHistoryService } from '../../../infrastructure/services/order-board-history.factory'

// Contratos internos: los DTO de dominio y GraphQL no son idénticos.
type SaleResult = {
  success: boolean
  message: string
  data?: unknown
  errors?: unknown[] | null
}

type StatusServices = ReturnType<typeof StatusOrderTypesServicesTenantFactory>
type OrderStatus = NonNullable<Awaited<ReturnType<StatusServices['findById']['execute']>>>

type StoreOrderParent = {
  id?: string | null
  idStore?: string | null
  idStatus?: string | null
  boardStatusId?: string | null
  status?: string | null
  statusOrder?: Partial<OrderStatus> | null
  dataValues?: {
    id?: string | null
    idStore?: string | null
    idStatus?: string | null
    boardStatusId?: string | null
    status?: string | null
  }
}

type FinancialRegisterSalesStoreInput = RegisterSalesStoreInput & FinancialSaleRequest & {
  delivery?: Parameters<typeof validateQuote>[0] | null
  expectedCheckoutTotal?: string | null
}

type ShoppingServices = ReturnType<typeof ShoppingCartServicesTenantFactory>
type CartLine = NonNullable<Awaited<ReturnType<ShoppingServices['getAllByRefCode']['execute']>>>[number]

type SoldExtra = {
  extraPrice?: number | string | null
  quantity?: number | string | null
  newExtraPrice?: number | string | null
  [field: string]: unknown
}

type SoldProduct = {
  dataExtra?: SoldExtra[] | null
  dataOptional?: Record<string, unknown>[] | null
  [field: string]: unknown
}

type CartLineWithProduct = CartLine & { products?: SoldProduct | null }

type GetAllSalesArgs = {
  idStore?: string
  search?: string
  min?: number
  max?: number
  fromDate?: string
  toDate?: string
  channel?: number
  tableId?: string
  first?: number | null
  after?: string | null
}

type TableKey = 'tableId' | 'tableSessionId' | 'tableNameSnapshot' | 'tableSectionSnapshot'
type TableParent = Partial<Record<TableKey, string | null>> & { dataValues?: Partial<Record<TableKey, string | null>> }
/** Reads a table column from a raw row or a Sequelize instance; '' means "no value". */
const tableField = (parent: TableParent, key: TableKey): string | null => {
  const value = parent?.[key] ?? parent?.dataValues?.[key]

  return typeof value === 'string' && value.trim() !== '' ? value : null
}
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)
const failure = (message: string, errors: unknown[] = []): SaleResult => ({
  success: false,
  message,
  data: null,
  errors
})
// Mantiene el contrato de salida utilizado por el schema actual. Los DTO
// devueltos por los servicios no son tipos GraphQL generados.
const toGraphQLResponse = (result: SaleResult): Maybe<ResponseSalesStore> =>
  result as unknown as Maybe<ResponseSalesStore>
const mapShoppingCart = (
  cart: CartLine,
  catalogStates: ReadonlyMap<string, number> = new Map(),
  extraImages: ReadonlyMap<string, string> = new Map()
): CartLineWithProduct & {
  tax: { code: string; kind: string; rate: number; base: number; amount: number; included: boolean } | null
} & {
  products: SoldProduct & {
    ExtProductFoodsAll?: SoldExtra[]
    ExtProductFoodOptional?: Record<string, unknown>[]
  }
} => {
  // El repositorio incluye asociaciones Sequelize y devuelve objetos planos;
  // su firma de dominio todavía no declara la propiedad `products`.
  const line = cart as CartLineWithProduct
  const product = line.products
  const productRow = product as unknown as Record<string, unknown> | undefined
  const taxSnapshot = soldLineTax(productRow)

  return {
    ...line,
    // TAX-2.3: persisted per-line tax (null when the line was sold without tax).
    tax: taxSnapshot
      ? {
          code: taxSnapshot.code, kind: taxSnapshot.kind, rate: Number(taxSnapshot.rate),
          base: Number(productRow?.taxBase ?? 0), amount: Number(productRow?.taxAmount ?? 0), included: taxSnapshot.included
        }
      : null,
    products: {
      ...product,
      // pId es el de la copia vendida; el producto del catálogo es optionalProductId.
      catalogProductId: typeof productRow?.optionalProductId === 'string' && productRow.optionalProductId.trim() !== '' ? productRow.optionalProductId : null,
      catalogState: typeof productRow?.optionalProductId === 'string' ? catalogStates.get(productRow.optionalProductId) ?? null : null,
      ExtProductFoodsAll: product?.dataExtra?.map(extra => ({
        ...extra,
        catalogExtraId: typeof (extra as Record<string, unknown>).originalExPid === 'string' ? (extra as Record<string, unknown>).originalExPid : null,
        // Imagen vigente del complemento original (si todavía existe su fila en el catálogo).
        extraImage: extraImages.get(String((extra as Record<string, unknown>).originalExPid)) ?? null,
        newExtraPrice: extra.newExtraPrice ??
          moneyNumber(productMinor(extra.extraPrice, Number(extra.quantity ?? 0), 'half-up', 'sold extra'))
      })),
      // Ids originales del catálogo: los de la copia vendida (opExPid / opSubExPid) no existen en el catálogo.
      ExtProductFoodOptional: product?.dataOptional?.map(optional => {
        const sold = optional as Record<string, unknown>
        const subs = sold.ExtProductFoodsSubOptionalAll

        return {
          ...optional,
          catalogOptionalId: typeof sold.originalExtraId === 'string' ? sold.originalExtraId : null,
          ...(Array.isArray(subs)
            ? {
                ExtProductFoodsSubOptionalAll: subs.map((sub: Record<string, unknown>) => ({
                  ...sub,
                  catalogSubOptionalId: typeof sub.optionalSubExtraId === 'string' ? sub.optionalSubExtraId : null
                }))
              }
            : {})
        }
      })
    }
  }
}
const publishSale = async (
  context: GraphQLContext,
  order: {
    id: string
    idStore: string
    pCodeRef: string
  }
): Promise<void> => {
  if (!context.pubsub) {
    console.warn('[NewStoreOrder] PubSub unavailable')

    return
  }

  if (!order.idStore || !order.pCodeRef) {
    console.warn('[NewStoreOrder] Invalid payload')

    return
  }

  try {
    await context.pubsub.publish(
      SocketEvents.NEW_STORE_ORDER,
      {
        newStoreOrder: order
      }
    )

    console.info('[NewStoreOrder] Published', {
      topic: SocketEvents.NEW_STORE_ORDER,
      idStore: order.idStore,
      pCodeRef: order.pCodeRef
    })
  } catch (error) {
    console.error('[NewStoreOrder] Publish failed', error)
  }
}

/**
 * True only when the database proves nothing was persisted for this sale reference (no sale
 * header and no payment with its idempotency key). Any doubt (lookup failure) answers false.
 * @param idStore - Store.
 * @param reference - Sale reference (pCodeRef).
 * @returns Whether the attempt certainly charged nothing.
 */
async function nothingCommitted (idStore: string, reference: string): Promise<boolean> {
  if (!reference.trim()) return false
  try {
    return await new SequelizeCashRepository(idStore).read(async tx => {
      if (await salesOf(tx).saleIdByReference(tx, idStore, reference)) return false
      const payment = await tx.query(`SELECT 1 AS "x" FROM ${tx.table('sale_payments')} WHERE "idempotencyKey" IN (:keys) LIMIT 1`,
        { keys: [`payment:${reference}`, `pay-${reference}`] })

      return payment.length === 0
    })
  } catch {
    return false
  }
}

/** Evidencia de pagos por venta resuelta una sola vez por request (cashPaymentEvidence y cashRounding la comparten). */
const attendantLoaders = new WeakMap<object, ReturnType<typeof settledTableAttendantLoader>>()
const saleEvidenceCache = new WeakMap<object, WeakMap<object, Promise<SalePayment[] | null>>>()

/**
 * Pagos registrados de la venta (sale_payments), solo si el cliente pide los campos que los usan.
 * Dato complementario: sin caja habilitada, sin permiso de caja o ante un error de lectura devuelve
 * null y deja un aviso; la venta se devuelve igual.
 */
function saleEvidence (parent: { idStore?: string | null, pCodeRef?: string | null }, context: GraphQLContext): Promise<SalePayment[] | null> {
  // Caché por request (context) y venta: nunca se comparte entre usuarios aunque se reutilice el objeto.
  const perRequest = saleEvidenceCache.get(context) ?? new WeakMap<object, Promise<SalePayment[] | null>>()

  saleEvidenceCache.set(context, perRequest)
  const cached = perRequest.get(parent)

  if (cached) return cached
  const read = (async (): Promise<SalePayment[] | null> => {
    const idStore = parent.idStore ?? null
    const pCodeRef = parent.pCodeRef ?? null

    if (!idStore || !pCodeRef) return null
    try {
      const actor = authorizedCash(context, 'read')

      // Se lee siempre con la tienda del actor; una venta de otro comercio no se consulta.
      if (actor.storeId !== idStore || !cashEnabled(actor.storeId)) return null
      const payments = await new SequelizeCashRepository(actor.storeId).read(tx => listPaymentEvidence(tx, actor.storeId, pCodeRef))
      const operators = new Map(await Promise.all([...new Set(payments.map(payment => payment.actorId))].map(async actorId => {
        try {
          const user = await UserServices.findById.execute(actorId)

          return [actorId, user?.name ?? null] as const
        } catch {
          return [actorId, null] as const
        }
      })))

      return payments.map(payment => ({ ...payment, actorName: operators.get(payment.actorId) ?? null }))
    } catch (error) {
      // Sin permiso de caja o caja deshabilitada es lo normal para algunos roles: no es un error.
      const code = (error as { code?: unknown } | null)?.code

      if (code !== 'FORBIDDEN' && code !== 'CASH_STORE_DISABLED') {
        LogWarning(`Sale payment evidence unavailable for ${pCodeRef}: ${error instanceof Error ? error.message : String(error)}`)
      }

      return null
    }
  })()

  perRequest.set(parent, read)

  return read
}

export const orderResolvers = {
  Type: {
    StoreOrders: {
      // TAX-2.7: getOneSalesStore already resolves it; listings batch it per request (no N+1).
      taxSummary: async (parent: { taxSummary?: unknown, stPId?: string | null, taxEngineVersion?: number | null, idStore?: string | null }, _args: Record<string, unknown>, context: GraphQLContext) => {
        if (parent.taxSummary !== undefined) return parent.taxSummary
        if (!hasTaxSnapshot(parent) || !parent.stPId) return null
        const idStore = context.access?.idStore ?? context.restaurant

        if (!idStore) return null

        return await saleTaxSummaryLoader(context, String(idStore)).load(String(parent.stPId))
      },
      // Same label as the printed ticket and WhatsApp. An unreadable document counts as not issued.
      nonFiscalLegend: async (parent: { pCodeRef?: string | null }, _args: Record<string, unknown>, context: GraphQLContext) => {
        const idStore = context.access?.idStore ?? context.restaurant

        if (!idStore || !parent.pCodeRef) return nonFiscalLegend(null)
        try {
          return nonFiscalLegend(await saleReceiptDocument(String(idStore), parent.pCodeRef))
        } catch (error) {
          LogWarning(`Sale fiscal document unavailable for ${parent.pCodeRef}: ${errorMessage(error)}`)

          return nonFiscalLegend(null)
        }
      },
      // Table fields come from the row itself (snapshot at sale time): no extra query, no N+1,
      // and the history survives renames or deactivation of the table.
      tableId: (parent: TableParent) => tableField(parent, 'tableId'),
      tableSessionId: (parent: TableParent) => tableField(parent, 'tableSessionId'),
      table: (parent: TableParent) => {
        const tableId = tableField(parent, 'tableId')

        if (!tableId) return null

        return {
          tableId,
          tableName: tableField(parent, 'tableNameSnapshot'),
          section: tableField(parent, 'tableSectionSnapshot')
        }
      },
      saleAttendant: async (parent: TableParent & { idStore?: string | null, pCodeRef?: string | null }, _: unknown, context: GraphQLContext) => {
        const { idStore, pCodeRef } = parent
        const sessionId = tableField(parent, 'tableSessionId')

        if (!idStore || !pCodeRef || !sessionId || idStore !== context.restaurant) return null
        let canOpenProfile = false

        try {
          requirePermission(context, 'orders', 'read')
        } catch {
          return null
        }
        try {
          canOpenProfile = requirePermission(context, 'employees', 'read').idStore === idStore
        } catch {
          // Sin employees.read se conserva el nombre de quien atendió, pero no el perfil.
        }
        let load = attendantLoaders.get(context)

        if (!load) {
          load = settledTableAttendantLoader(idStore)
          attendantLoaders.set(context, load)
        }
        const actorId = await load(sessionId, pCodeRef)
        const identity = actorId ? await findAttendantIdentity(idStore, actorId, context) : null

        if (!identity) return null

        return { employeeId: canOpenProfile ? identity.profile?.eId ?? null : null, name: identity.name, role: identity.role }
      },
      cashPaymentEvidence: async (parent: { idStore?: string | null, pCodeRef?: string | null }, _args: Record<string, unknown>, context: GraphQLContext) =>
        await saleEvidence(parent, context),
      cashRounding: async (parent: { idStore?: string | null, pCodeRef?: string | null }, _args: Record<string, unknown>, context: GraphQLContext): Promise<SaleCashRoundingView | null> => {
        const payments = await saleEvidence(parent, context)

        if (!payments) return null
        try {
          return saleCashRounding(payments)
        } catch (error) {
          LogWarning(`Sale cash rounding inconsistent for ${parent.pCodeRef ?? '?'}: ${error instanceof Error ? error.message : String(error)}`)

          return null
        }
      },
      refundSummary: async (parent, _args, context) => {
        if (!parent.pCodeRef) return null

        const actor = authorizedCash(context, 'read')

        if (
          !parent.idStore ||
          actor.storeId !== parent.idStore
        ) {
          throw new Error('REFUND_TENANT_MISMATCH')
        }

        return new GetRefundAccounting(
          new SequelizeCashRepository(actor.storeId)
        ).execute(parent.pCodeRef)
      },
      getUser: async (parent: StoreOrderParent, _args: Record<string, unknown>, context: GraphQLContext) => {
        const idUser = parent?.dataValues?.id ?? context.User?.id

        // One read per request: a listing asks for the same user on every row.
        return idUser ? memoPerRequest(context, 'order.user', String(idUser), () => UserServices.findById.execute(idUser)) : null
      },

      getOneStore: async (parent: StoreOrderParent, _args: Record<string, unknown>, context: GraphQLContext) => {
        const idStore = parent?.dataValues?.idStore

        return idStore ? memoPerRequest(context, 'order.store', String(idStore), () => StoreServicesPublic.findById.execute(idStore)) : null
      },

      statusOrder: async (parent: StoreOrderParent, _args: Record<string, unknown>, context: GraphQLContext) => {
        const idStore = context.restaurant

        if (!idStore) return null

        // getOneSalesStore ya cargó el estado completo; no repetir la consulta.
        if (parent.statusOrder?.idStatus && parent.statusOrder?.name) {
          return parent.statusOrder
        }

        const idStatus = parent.boardStatusId ?? parent.dataValues?.boardStatusId ?? parent.idStatus ?? parent.dataValues?.idStatus
        const name = parent.statusOrder?.name?.trim()

        if (!idStatus && !name) return null

        const services = StatusOrderTypesServicesTenantFactory(idStore)

        // A store has a handful of statuses and a listing has hundreds of rows: one read per status and request.
        if (idStatus) return memoPerRequest(context, `order.status.${idStore}`, String(idStatus), () => services.findById.execute(idStatus))

        return name ? memoPerRequest(context, `order.statusName.${idStore}`, name, () => services.findByName.execute(name)) : null
      }
    }
  },

  Query: {
    /** Board columns and their rules (status columns + derived REFUNDED and CORRECTED columns). */
    getOrderBoardColumns: async (_parent: unknown, _args: unknown, context: GraphQLContext) => {
      const storeId = new ContextValidator(context).validateUserSession()

      if (!storeId) throw new Error('Usuario o comercio no autorizado.')

      return await loadBoardColumns(String(storeId))
    },
    /** Orders board paged in SQL (see GetSalesBoardUseCase). */
    getSalesStoreBoard: async (_parent: unknown, args: SalesBoardInput, context: GraphQLContext) => {
      const storeId = new ContextValidator(context).validateUserSession()

      if (!storeId) throw new GraphQLError('Usuario o comercio no autorizado.', { extensions: { code: 'FORBIDDEN' } })
      const idStore = String(storeId)
      const facts = SalesServicesFactory(idStore).facts

      try {
        const boardColumns = loadBoardColumns(idStore)
        const board = await new GetSalesBoardUseCase({
          reader: sqlSalesBoardReader(sequelizeSqlPort(idStore), idStore),
          columns: async () => (await boardColumns).map(column => column.id),
          dateOrderColumns: async () => (await boardColumns).filter(column => column.sortMode === 'DATE').map(column => column.id),
          refundMarks: async references => (await facts.byReferences(references)).map(fact => {
            const settlement = settleSale(fact)

            return {
              saleId: fact.saleId,
              fullyRefunded: settlement.state === 'FULLY_REFUNDED',
              corrected: fact.corrected === true,
              refundPending: settlement.refundPending,
              confirmedRefundMinor: settlement.confirmedRefundMinor
            }
          }),
          timezone: async () => await loadStoreTimezone(idStore)
        }).execute(args)

        return { ...board, pages: board.pages.map(page => ({ columnIds: page.columnIds, pagination: page.pagination, data: page.rows })) }
      } catch (error) {
        if (error instanceof SalesBoardError) throw new GraphQLError(error.code, { extensions: { code: 'BAD_USER_INPUT' } })
        throw error
      }
    },
    getOrderBoardHistory: async (
      _parent: unknown,
      args: { pCodeRef: string; page?: number | null; pageSize?: number | null },
      context: GraphQLContext
    ) => {
      // Never accept a storeId/tenant schema from GraphQL arguments.
      const storeId = new ContextValidator(context).validateUserSession()
      const actorId = context.User?.id

      if (!storeId || !actorId) {
        return {
          success: false, message: 'Sesión no autorizada.', code: 'FORBIDDEN', data: null
        }
      }
      // Attach the same orders:read RBAC check used by your application here.
      try {
        const data = await createOrderBoardHistoryService(storeId).execute({
          storeId,
          actorId,
          pCodeRef: args.pCodeRef,
          page: args.page ?? 1,
          pageSize: args.pageSize ?? 10
        })

        return { success: true, message: 'Historial consultado.', code: null, data }
      } catch (error) {
        if (error instanceof OrderBoardHistoryError) {
          return { success: false, message: error.message, code: error.code, data: null }
        }
        LogDanger(`getOrderBoardHistory failed: ${error instanceof Error ? error.message : String(error)}`)

        return {
          success: false, message: 'No fue posible consultar el historial.',
          code: 'INTERNAL_ERROR', data: null
        }
      }
    },
    getOneSalesStore: async (_parent: unknown, args: { pCodeRef?: string | null }, context: GraphQLContext) => {
      const pCodeRef = args.pCodeRef

      if (!pCodeRef) {
        return failure('Code sale reference is required', [{
          message: 'Code sale reference is required',
          path: ['pCodeRef'],
          type: 'required',
          context: { label: 'pCodeRef', key: 'pCodeRef' }
        }])
      }

      const idStore = new ContextValidator(context).validateUserSession()

      if (!idStore) return failure('Store not found')

      const orderServices = StatusOrderServicesTenantFactory(idStore)
      const response = await orderServices.getOneByCodeRef.execute(pCodeRef)

      if (!response?.success || !response.data) {
        throw new Error(response?.message ?? 'Error al obtener la venta')
      }

      const {
        id: clientId,
        idStatus,
        payId,
        createdAt,
        shoppingCartRefCode,
        discount,
        discountType,
        discountValue,
        discountAmount,
        netTotal,
        totalProductsPrice: headerTotalProductsPrice,
        valueDelivery, tip, change
      } = response.data
      const shoppingServices = ShoppingCartServicesTenantFactory(idStore)
      const storeServices = StoreServicesTenantFactory(idStore)
      const clientServices = ClientServicesTenantFactory(idStore)
      const statusServices = StatusOrderTypesServicesTenantFactory(idStore)
      const paymentServices = PaymentMethodServicesFactory(idStore)
      // Todas estas lecturas dependen de la cabecera, pero no entre sí.
      const [shopping, store, client, paymentMethod, statusOrder] = await Promise.all([
        shoppingServices.getAllByRefCode.execute(String(shoppingCartRefCode), pCodeRef),
        storeServices.findById.execute(idStore),
        // Historial: el cliente de una venta se resuelve aunque esté inactivo (findById solo ve activos).
        clientServices.getOne.execute(String(clientId || idStore)),
        payId ? paymentServices.getOneById.execute(String(payId)) : Promise.resolve(null),
        idStatus ? statusServices.findById.execute(idStatus) : Promise.resolve(null)
      ])
      // Estado actual de los productos originales (una consulta): permite distinguir desactivado de eliminado.
      const catalogIds = [...new Set((shopping ?? [])
        .map(line => (line as { products?: { optionalProductId?: unknown } | null }).products?.optionalProductId)
        .filter((id): id is string => typeof id === 'string' && id.trim() !== ''))]
      const catalogStates = new Map<string, number>()

      if (catalogIds.length > 0) {
        try {
          const rows = await models.Product.schema(getTenantName(String(idStore))).findAll({
            where: { pId: { [Op.in]: catalogIds } }, attributes: ['pId', 'pState'], raw: true
          }) as unknown as Array<{ pId: string, pState: number }>

          for (const row of rows) catalogStates.set(String(row.pId), Number(row.pState))
        } catch (error) {
          LogWarning(`Catalog state lookup failed: ${errorMessage(error)}`)
        }
      }

      // Imágenes de los complementos originales (una consulta): la copia vendida no guarda la imagen.
      const extraIds = [...new Set((shopping ?? [])
        .flatMap(line => ((line as { products?: { dataExtra?: Array<{ originalExPid?: unknown }> | null } | null }).products?.dataExtra ?? []))
        .map(extra => extra?.originalExPid)
        .filter((id): id is string => typeof id === 'string' && id.trim() !== ''))]
      const extraImages = new Map<string, string>()

      if (extraIds.length > 0) {
        try {
          const rows = await models.ProductExtra.schema(getTenantName(String(idStore))).findAll({
            where: { exPid: { [Op.in]: extraIds } }, attributes: ['exPid', 'extraImage'], raw: true
          }) as unknown as Array<{ exPid: string, extraImage: string | null }>

          for (const row of rows) if (row.extraImage) extraImages.set(String(row.exPid), row.extraImage)
        } catch (error) {
          LogWarning(`Extra images lookup failed: ${errorMessage(error)}`)
        }
      }

      const { deliveryTerms, deliverySnapshotIssue } = await readSaleDeliveryTerms(idStore, pCodeRef, response.data.stPId)
      // TAX-2.3: versioned sales are verified with each line's persisted tax snapshot and the
      // header's taxAddedTotal; unversioned sales exactly as before (no tax fields read).
      const taxHeader = response.data as { taxEngineVersion?: number | null; taxIncludedTotal?: unknown; taxAddedTotal?: unknown; taxDeliveryTotal?: unknown }
      const persistedTax = withPersistedLineTax((shopping ?? []) as unknown as Array<Record<string, unknown>>, taxHeader,
        line => line.products as Record<string, unknown> | null)
      const lines = persistedTax.lines
      const financials = computePersistedSaleTotals(
        lines as unknown as Parameters<typeof computePersistedSaleTotals>[0],
        {
          totalProductsPrice: headerTotalProductsPrice, discountType, discountValue,
          discountAmount, netTotal, discount, valueDelivery, tip, deliveryTerms, deliverySnapshotIssue,
          ...(persistedTax.taxAdded !== undefined ? { taxAdded: persistedTax.taxAdded } : {})
        },
        { lang: 'es', includeLines: true }
      )
      const financialView = mapSaleFinancials(financials, {
        totalProductsPrice: headerTotalProductsPrice, discountType, discountValue,
        discountAmount, netTotal, discount, valueDelivery, tip, change,
        taxEngineVersion: taxHeader.taxEngineVersion ?? null, taxIncludedTotal: taxHeader.taxIncludedTotal, taxAddedTotal: taxHeader.taxAddedTotal
      })
      const taxSummary = hasTaxSnapshot(taxHeader)
        ? await readSaleTaxSummary(idStore, String(response.data.stPId))
        : null

      if (!financials.valid) {
        // Historical mismatch is a reconciliation task, not permission to overwrite a sale.
        LogWarning(`Sale financial reconciliation: ${financials.issues.join(', ')}`)
      }
      const sale = {
        id: clientId,
        idStore,
        payId,
        channel: response.data.channel,
        pSState: response.data.pSState,
        locationUser: response.data.locationUser,
        updatedAt: response.data.updatedAt ? convertTimezone(response.data.updatedAt as Date) : null,
        createdAt: convertTimezone(createdAt as Date),
        store,
        client: client?.success ? client.data : undefined,
        shoppingCarts: shopping?.map(line => mapShoppingCart(line, catalogStates, extraImages)),
        pCodeRef,
        shoppingCartRefCode,
        info: { pCodeRef },
        paymentMethod,
        statusOrder: statusOrder ?? null,
        boardStatusId: response.data.boardStatusId ?? null,
        // Table snapshot of the sale: the StoreOrders.table field resolves from these columns.
        tableId: response.data.tableId ?? null,
        tableSessionId: (response.data as { tableSessionId?: string | null }).tableSessionId ?? null,
        tableNameSnapshot: (response.data as { tableNameSnapshot?: string | null }).tableNameSnapshot ?? null,
        tableSectionSnapshot: (response.data as { tableSectionSnapshot?: string | null }).tableSectionSnapshot ?? null,
        discount,
        discountType: discountType ?? null,
        discountValue: discountValue != null ? Number(discountValue) : null,
        discountAmount: financials.discountAmount,
        totalProductsPrice: financials.gross,
        netTotal: financials.netTotal,
        valueDelivery: financialView.delivery,
        tip: financialView.tip,
        change: financialView.change,
        totals: mapLegacyTotals(financials.totals),
        financials: financialView,
        // TAX-2.3 persisted fiscal snapshot (null on unversioned sales).
        taxEngineVersion: taxHeader.taxEngineVersion ?? null,
        taxIncludedTotal: hasTaxSnapshot(taxHeader) ? Number(taxHeader.taxIncludedTotal ?? 0) : null,
        taxAddedTotal: hasTaxSnapshot(taxHeader) ? Number(taxHeader.taxAddedTotal ?? 0) : null,
        taxDeliveryTotal: hasTaxSnapshot(taxHeader) ? Number(taxHeader.taxDeliveryTotal ?? 0) : null,
        taxSummary
      }

      return { success: true, message: response.message, data: sale }
    },

    getAllSalesStore: async (
      _parent: unknown,
      args: GetAllSalesArgs,
      context: GraphQLContext
    ) => {
      const idStore = new ContextValidator(context)
        .validateUserSession()

      if (!idStore) {
        throw new Error('Session expired')
      }

      if (args.idStore && args.idStore !== idStore) {
        throw new Error('FORBIDDEN')
      }

      const services = StatusOrderServicesTenantFactory(idStore)
      const response = await services.getAllByStatusType.execute({
        idStore,
        search: args.search,
        min: args.min,
        max: args.max,
        fromDate: args.fromDate,
        toDate: args.toDate,
        channel: args.channel,
        tableId: typeof args.tableId === 'string' && args.tableId.trim() !== '' ? args.tableId.trim() : undefined,
        first: args.first ?? undefined,
        after: typeof args.after === 'string' && args.after.trim() !== '' ? args.after.trim() : undefined
      })

      if (!response?.success) {
        throw new Error(
          response?.message ?? 'Error al consultar las órdenes'
        )
      }

      return response.data ?? []
    }

  },

  Mutation: {
    /** Order of a stage's board column (operation policy: settings/update). */
    setOrderBoardColumnSort: async (_parent: unknown, args: { idStatus: string, sortMode: string }, context: GraphQLContext) => {
      const storeId = new ContextValidator(context).validateUserSession()

      if (!storeId) return { success: false, message: 'Usuario o comercio no autorizado.', code: 'FORBIDDEN' }
      const sortMode = BOARD_SORT_MODES.find(mode => mode === args.sortMode)
      const idStatus = args.idStatus?.trim()

      if (!sortMode || !idStatus || idStatus.length > 36) return { success: false, message: 'Orden o etapa no válidos.', code: 'INVALID_INPUT' }
      const [updated] = await models.StatusOrderTypes.schema(getTenantName(String(storeId)))
        .update({ boardSort: sortMode }, { where: { idStatus, active: true } })

      if (!updated) return { success: false, message: 'La etapa no existe o está inactiva.', code: 'STATUS_NOT_FOUND' }

      return { success: true, message: sortMode === 'DATE' ? 'La columna se ordena por fecha.' : 'La columna usa el orden manual.', code: null }
    },
    moveOrderBoardStatus: async (
      _parent: unknown,
      args: { input: { pCodeRef: string; expectedStatusId: string; toStatusId: string; abovePCodeRef?: string | null; belowPCodeRef?: string | null } },
      context: GraphQLContext
    ) => {
      // Session is the ONLY source for storeId; never trust a client-supplied tenant.
      const storeId = new ContextValidator(context).validateUserSession()
      const actorId = context.User?.id

      if (!storeId || !actorId) return {
        success: false, message: 'Usuario o comercio no autorizado.', code: 'FORBIDDEN', data: null
      }
      // Attach RBAC/permission verification here before enabling for all operators.
      try {
        const data = await createOrderBoardService(storeId).execute({
          ...args.input,
          storeId,
          actorId
        })

        if (data.toStatusId !== data.fromStatusId) await afterStageChange(context.pubsub, storeId, data)

        return { success: true, message: 'Posición del tablero guardada.', code: null, data }
      } catch (error) {
        if (error instanceof OrderBoardError) return {
          success: false, message: error.message, code: error.code, data: null
        }
        LogDanger(`moveOrderBoardStatus failed: ${error instanceof Error ? error.message : String(error)}`)

        return {
          success: false, message: 'No fue posible actualizar el tablero.', code: 'INTERNAL_ERROR', data: null
        }
      }
    },
    registerSalesStore: async (_parent: unknown, args: FinancialRegisterSalesStoreInput, context: GraphQLContext): Promise<Maybe<ResponseSalesStore>> => {
      const startedAt = Date.now()

      if (process.env.NODE_ENV === 'development') {
        // Debug dump only: it must never block or fail the sale.
        const directory = join(process.cwd(), 'debug')
        const filePath = join(directory, 'registerSalesStore-args.json')

        try {
          await mkdir(directory, { recursive: true })
          await writeFile(filePath, JSON.stringify(args, null, 2), 'utf8')
          console.log('[registerSalesStore] JSON guardado:', filePath)
        } catch (error) {
          console.warn('[registerSalesStore] No se pudo guardar el JSON de depuración:', (error as Error).message)
        }
      }

      // The session tenant is the only source of the store id.
      const idStore = new ContextValidator(context).validateUserSession()

      if (!idStore) return toGraphQLResponse(failure('Store not found'))

      // Subscription (ENFORCE): a NEW sale is blocked; charging an open tab or waitlist order only within the grace.
      const license = await LicensingServices.license.gate(idStore)
      const financialEnabled = cashEnabled(idStore)
      const sale = RegisterSaleFactory({
        idStore,
        financialEnabled,
        license,
        command: args as unknown as RegisterSaleCommand,
        pubsub: context.pubsub,
        cashActor: () => {
          const actor = authorizedCash(context, 'collect')

          requireRule(actor.storeId === idStore, 'FORBIDDEN', 'Comercio inválido')

          return actor
        },
        publish: order => {
          // Post-commit: stock and reservations changed with the sale.
          scheduleInventoryFlush(idStore)

          return publishSale(context, order)
        },
        // Visibility policy: with OWN scope only the tabs/orders the cashier handles can be charged.
        tableSessions: () => tableSessionSettlement(idStore, { id: String(context.User?.id ?? ''), scope: visibilityScope(context.access, idStore, 'tables') }),
        pendingSales: () => pendingSaleSettlement(idStore, visibilityScope(context.access, idStore, 'orders')),
        // Post-commit only; never throws (the sale is already committed).
        publishTableSale: async event => {
          try { publishTableSaleActivity(event) } catch { LogDanger('registerSalesStore: table activity not published') }
        },
        // Post-commit: código y total al WhatsApp del comercio si el propietario lo activó.
        notifySale: notifyStoreOfSale
      })

      try {
        // D-12 (RT-06-02): cortesías y descuentos > StoreSettings.maxDiscountPercent exigen dueño u orders.approve.
        const result = await sale.execute(args as unknown as RegisterSaleCommand, {
          userId: context.User?.id ?? null, canApproveDiscount: canApproveDiscount(context.access, idStore)
        })

        if (result.success) {
          LogInfo(`RegisterSalesStore executed in ${((Date.now() - startedAt) / 1000).toFixed(2)} seconds for store ${idStore}`)
          const pendingSaleId = (args as { pendingSaleId?: string | null }).pendingSaleId

          if (typeof pendingSaleId === 'string' && pendingSaleId.trim() !== '') {
            // Post-commit: the waitlist order left every device's list.
            await publishPendingSalesActivity(context.pubsub, {
              eventType: 'COMPLETED', storeId: idStore, pendingSaleId, ticket: null, actorId: context.User?.id ?? null
            })
          }
        }

        return toGraphQLResponse(result)
      } catch (error) {
        // Authorization (cash actor) and other pre-sale failures.
        if (error instanceof CashError) {
          return toGraphQLResponse(failure(error.message, [{ message: error.message, path: ['paymentInput'], type: error.code }]))
        }
        LogDanger(`Error in registerSalesStore: ${errorMessage(error)}`)

        // An unexpected error is only "unknown" if something may have been committed. The sale and
        // its payment are written in one transaction: when neither exists for this reference the
        // attempt provably charged nothing, so answer a definitive rejection (with the real cause)
        // instead of the cautious "verify the original payment", which the POS would keep retrying.
        if (financialEnabled && await nothingCommitted(idStore, String((args as { pCodeRef?: unknown }).pCodeRef ?? ''))) {
          return toGraphQLResponse(failure(`No se registró la venta: ${errorMessage(error)}`))
        }

        return toGraphQLResponse(failure(financialEnabled
          ? 'Verifica el pago original: no fue posible confirmar el resultado'
          : errorMessage(error)))
      }
    },

    createOrder: async (
      _parent: unknown,
      _args: { idStore: string; pdpId: string; totalProductsPrice: number; unidProducts: number },
      context: GraphQLContext
    ) => {
      // The session tenant is the only source of the store id: a client-supplied store would notify another tenant.
      const storeId = new ContextValidator(context).validateUserSession()

      if (!storeId) throw new GraphQLError('Usuario o comercio no autorizado.', { extensions: { code: 'FORBIDDEN' } })
      // Mantiene el comportamiento de esta operación legado: solo evento.
      const newOrder = {
        id: Math.random().toString(36).substring(2, 15),
        idStore: String(storeId),
        pCodeRef: Math.random().toString(36).substring(2, 15)
      }

      // No hay escritura en esta operación; conserva la entrega best-effort.
      try {
        await context.pubsub.publish(SocketEvents.NEW_STORE_ORDER, { newStoreOrder: newOrder })
      } catch (error) {
        LogWarning(`NEW_STORE_ORDER publish failed: ${errorMessage(error)}`)
      }

      return newOrder
    }
  }
}
