import type { LineTax } from 'exact-cart-totals'
import { AccountingError } from '@modules/accounting/domain/journal'
import { CashError, requireRule } from '@modules/cash_management/domain/services/cash-money'
import { displayMinor } from '@modules/delivery/domain/services/delivery-money'
import { InsufficientStockError, StockValidationError } from '@modules/stock/domain/errors/errors'
import { InventoryLotError, parseStockOrigin } from '@modules/stock/domain/inventory-lots'
import { shortfallMessage } from '@modules/stock/domain/inventory-reservation'
import { mergeDeliveryTax, resolveDeliveryTax } from '@modules/taxes/domain/delivery-tax'
import { frozenTaxCategory, type SoldTaxSnapshot,TAX_ENGINE_VERSION, taxRowsWithActivity, toEngineTax, toSoldTaxSnapshot } from '@modules/taxes/domain/sale-tax-snapshot'
import { blocksSaleByTaxDecision, TAX_DECISION_REQUIRED, TAX_DECISION_REQUIRED_MESSAGE } from '@modules/taxes/domain/tax-profile'
import { Channel } from '@shared/constants/channel'
import { PickUpMethod } from '@shared/constants/typePickUp'
import { isDiskFull } from '@shared/utils/disk-full'
import { LogDanger, LogInfo, LogWarning } from '@shared/utils/logger.utils'
import { deliveryTermsFromMinor } from 'exact-cart-totals'
import { v4 as uuidv4 } from 'uuid'

import { MAX_SALE_LINES } from '../../domain/sale-limits'
import { normalizeSellableExtras } from '../order-total'
import {
 assertSoldRows, calculateSalePricing, type PricingRow, verifySalePricing
} from '../sale-pricing'
import {
  assertClientMoney, assertDiscountAuthority, assertDiscountHeader, assertSaleHeader, assertTaxHeader, cents, DEFAULT_MAX_DISCOUNT_PERCENT,
  type DiscountAuthority, normalizeSaleDiscount, positiveQuantity
} from '../sale-pricing-policy'
import { findOptionalSelectionError } from './optional-selection'
import type {
  DeliveryTerms, PersistedSale, RegisterSaleCommand, RegisterSaleDeps, SaleActor, SaleLineInput,
  SalePaymentPort, SaleResult, SaleTable, ServiceResult, SettledLine
} from './register-sale.ports'

/** Shopping-cart row state for a live sale line (StateShoppingCart.ACTIVE). */
const LINE_ACTIVE = 1

/** 2.4: tipo de documento de origen de la salida de inventario por venta (`stock_history.sourceDocType`). */
export const SALE_STOCK_SOURCE = 'SALE'

const pCodeRefOf = (command: { pCodeRef?: unknown }): string => String(command.pCodeRef)
const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** '' / whitespace / non-string mean "no table" (takeaway, delivery, counter sale). */
export const normalizeTableId = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null

/** Business rejection raised by the table-session port (kept structural: no import of that module). */
const isTableSessionError = (error: unknown): error is Error & { code: string } =>
  error instanceof Error && error.name === 'TableSessionError' && typeof (error as { code?: unknown }).code === 'string'
const tableFailure = (message: string, type: string, path = 'tableId'): SaleResult =>
  saleFailure(message, [{ message, path: [path], type }])

export const saleFailure = (message: string, errors: unknown[] = []): SaleResult => ({ success: false, message, data: null, errors })

const licenseFailure = (message: string): SaleResult =>
  saleFailure(message, [{ message, path: ['license'], type: 'LICENSE_REQUIRED', context: { label: 'license', key: 'license' } }])
const existingSale = (data: unknown): SaleResult => ({ success: true, message: 'Sale already registered', data, errors: [] })
/** Tags a shortfall with the unit kind and its catalog name (the stock service only knows the id). */
const identifyShortfall = async (decrement: Promise<void>, unitType: 'PRODUCT' | 'EXTRA', name: string | undefined): Promise<void> => {
  try {
    await decrement
  } catch (error) {
    if (error instanceof InsufficientStockError) error.payload = { ...error.payload, unitType, name: error.payload.name ?? name }
    throw error
  }
}

/** Thrown inside the transaction to roll the whole sale back with a business response. */
export class SaleAbort extends Error {
  constructor (readonly response: SaleResult, readonly recheckIdempotency = false) {
    super(response.message)
    this.name = 'SaleAbort'
  }
}

const DISK_FULL_MESSAGE = 'La venta no se registró: el disco del equipo principal está lleno. Libera espacio en ese equipo y vuelve a cobrar.'

export const isUniqueViolation = (error: unknown): boolean => {
  const candidate = error as { name?: string; code?: string; parent?: { code?: string }; original?: { code?: string } } | null

  return candidate?.name === 'SequelizeUniqueConstraintError' ||
    candidate?.code === '23505' ||
    candidate?.parent?.code === '23505' ||
    candidate?.original?.code === '23505' ||
    /unique constraint|duplicate key|already exists/i.test(errorMessage(error))
}

const DELIVERY_MONEY_FIELDS = ['posChargeMinor', 'externalChargeMinor', 'merchantRevenueMinor', 'thirdPartyPayableMinor',
  'merchantCostMinor', 'customerFeeMinor', 'providerCostMinor'] as const

/**
 * Registers a POS sale in ONE transaction: payment authorization, delivery quote, catalog
 * prices (never the client's), stock, cart lines, extras, optionals, header, delivery snapshot
 * and payment evidence. The server total must match the client's expected checkout total.
 * Retries with the same reference return the original sale only when its payment evidence matches.
 */
export class RegisterSaleUseCase {
  constructor (private readonly deps: RegisterSaleDeps) {}

  async execute (command: RegisterSaleCommand, actor: SaleActor): Promise<SaleResult> {
    const { deps } = this
    const idStore = deps.storeId
    let payment: SalePaymentPort | null = null
    let creatingHeader = false
    let saleTable: SaleTable | null = null
    // Grouped tab ("unificar mesas"): the sale records every table it served, not only the main one.
    let groupTableName: string | null = null
    let settledVersion: number | null = null
    let committedTotal: string | null = null
    let settledEvents: NonNullable<Awaited<ReturnType<NonNullable<RegisterSaleDeps['tableSessions']>['settle']>>['events']> = []
    const tableId = normalizeTableId(command.tableId)
    const tableSessionId = normalizeTableId(command.tableSessionId)
    // A historical or conflicting reference must not unlock the POS attempt.
    const verifyReplay = async (): Promise<SaleResult | null> => {
      if (!payment) return null
      const identity = await payment.findVerifiedReplay()

      if (!identity) return null
      const previous = await deps.orders.findByReference(command.pCodeRef)

      requireRule(previous?.success && previous.data && previous.data.stPId === identity.stPId &&
        previous.data.idStore === idStore && previous.data.pCodeRef === command.pCodeRef,
      'IDEMPOTENCY_CONFLICT', 'La venta y su evidencia no coinciden')

      return existingSale(previous!.data)
    }

    try {
      if (!await deps.storeExists()) return saleFailure('Store not found')
      if (!Array.isArray(command.input) || command.input.length === 0) return saleFailure('No products to add')
      if (command.input.length > MAX_SALE_LINES) return saleFailure(`A sale can carry at most ${MAX_SALE_LINES} lines`)
      if (typeof command.pCodeRef !== 'string' || !command.pCodeRef.trim()) return saleFailure('Code sale reference is required')
      if (typeof command.shoppingCartRefCode !== 'string' || !command.shoppingCartRefCode.trim()) {
        return saleFailure('Shopping cart reference is required')
      }
      // Voluntary tip (Ley 1935: 10% is only a suggestion): finite, >= 0, at most 2 decimals.
      const tipError = invalidMoney(command.tip ?? 0, 'tip')

      if (tipError) return saleFailure(`Propina inválida: ${tipError}`, [{ message: tipError, path: ['tip'], type: 'tip.invalid' }])
      if (tableSessionId && !tableId) return tableFailure('Selecciona la mesa de la cuenta que vas a cobrar', 'table.required')
      if (tableSessionId && !deps.tableSessions) return tableFailure('Las cuentas de mesa no están disponibles', 'table.session.unavailable', 'tableSessionId')
      if (tableSessionId) {
        // A tab is charged exactly at the amounts it shows: courtesies and discounts would close
        // it as fully paid while charging less than it consumed.
        if (command.input.some(line => line?.free === true)) {
          return tableFailure('Una cuenta de mesa no admite productos en cortesía: anúlalos en la cuenta con autorización', 'table.session.free_line', 'tableSessionId')
        }
        const discountValue = Number((command.discount as { value?: unknown } | null | undefined)?.value ?? 0)

        if (Number.isFinite(discountValue) && discountValue > 0) {
          return tableFailure('Una cuenta de mesa se cobra sin descuentos', 'table.session.discount', 'tableSessionId')
        }
      }

      // Subscription (ENFORCE): only a NEW sale is blocked. An id alone proves nothing: tableSessions.consume and
      // pendingSales.complete abort the sale inside the transaction unless that tab/order exists and is open.
      const chargesOpenOrder = Boolean((tableSessionId && deps.tableSessions) ||
        (typeof command.pendingSaleId === 'string' && command.pendingSaleId.trim() && deps.pendingSales))

      if (deps.license?.newSale && !chargesOpenOrder) return licenseFailure(deps.license.newSale)
      // Charging an open tab/order of a blocked store: see SaleGate.settleOrder. `openedAt` comes from its row.
      const assertOpenOrderLicense = (openedAt: string | null | undefined): void => {
        if (!deps.license?.newSale) return
        const message = openedAt ? deps.license.settleOrder(new Date(openedAt)) : deps.license.newSale

        if (message) throw new SaleAbort(licenseFailure(message))
      }

      if (deps.financialEnabled) {
        payment = deps.createPayment()
        const replay = await verifyReplay()

        if (replay) return replay
      } else {
        // Never ignore a financial request, even when a store has been disabled.
        if (command.cashSessionId != null || command.paymentInput != null || command.paymentInputs != null) {
          return saleFailure('Verifica el pago original: la gestión de caja no está habilitada')
        }
        // Compatibility only for explicitly disabled stores.
        const previous = await deps.orders.findByReference(command.pCodeRef)

        if (previous?.success && previous.data) return existingSale(previous.data)
      }
      // The tenant UNIQUE on pCodeRef (uq_orders_statuses_pcoderef) is the final guarantee against a concurrent
      // retry, BUT only where it exists: tenants with legacy duplicates run without it (migration 20261201170000
      // logs SALE_DUPLICATE_PCODEREF and boot logs it again) until `repair:unique-indexes`. Known risk (H9 lote 5):
      // with financialEnabled=false two truly concurrent requests with the same pCodeRef can both pass the lookup
      // above and duplicate the sale on such a tenant. An app lock per (store, pCodeRef) needs a new port +
      // advisory lock (not cheap here); the mitigation is deduplicating and running the repair.

      // TAX-2.3: one fiscal profile per sale; the rate in force at the sale date.
      const taxAt = new Date()
      const taxProfile = deps.taxes ? await deps.taxes.loadProfile(taxAt) : null

      // H-04: after the replay (a registered sale is always returned) and before any write or lock.
      if (taxProfile && blocksSaleByTaxDecision(taxProfile)) {
        return saleFailure(TAX_DECISION_REQUIRED_MESSAGE, [{ message: TAX_DECISION_REQUIRED_MESSAGE, path: ['taxEnabled'], type: TAX_DECISION_REQUIRED }])
      }

      const lines = this.prepareLines(command.input, actor.userId)
      // D-12 (RT-06-02): cortesías y descuento > umbral exigen orders.approve, antes de cualquier escritura.
      // AMOUNT se vuelve a validar como % del elegible del servidor en cuanto se conoce (rollback).
      const hasFree = lines.some(line => line.isFree)
      // R2: a resumed waitlist order keeps who saved its courtesy/discount; otherwise the charging user.
      let pendingDiscountBy: string | null = null
      const requestedDiscount = normalizeSaleDiscount(command.discount)
      const canApprove = actor.canApproveDiscount === true
      // The store cap is read only when it decides something (a discount without the permission).
      const readCap = !canApprove && !hasFree && (requestedDiscount?.value ?? 0) > 0 && deps.maxDiscountPercent
      const discountAuthority: DiscountAuthority = { canApprove, maxPercent: readCap ? await readCap() : DEFAULT_MAX_DISCOUNT_PERCENT }

      assertDiscountAuthority(discountAuthority, { hasFree, discount: requestedDiscount })
      const [concludedStatusId, defaultClientId] = await Promise.all([
        deps.lookups.concludedStatusId(),
        deps.lookups.defaultClientId()
      ])
      const created = await deps.runInTransaction(async tx => {
        // Lock every product first, in a deterministic order (sorted pId), with a write.
        // Cart order would let A+B vs B+A deadlock on Postgres; starting with a write also
        // keeps SQLite from failing to upgrade a read snapshot when several registers sell.
        const plates = [...new Set(lines.map(({ item }) => String(item.pId)))]
        // F13: los insumos de las recetas se bloquean en la misma pasada ordenada que los platos.
        const ingredients = deps.recipes ? await deps.recipes.ingredientsOf(plates, tx) : []
        const lockOrder = [...new Set([...plates, ...ingredients])].sort()

        await deps.catalog.lockProducts(lockOrder, tx)
        // Then ALL extras of the sale, sorted (products → extras): no per-line order inversions.
        const extraOrder = [...new Set(lines.flatMap(({ item }) => (Array.isArray(item.dataExtra) ? item.dataExtra : [])
          .filter(extra => extra?.exPid != null && Number(extra.quantity ?? 0) > 0).map(extra => String(extra.exPid))))].sort()

        if (extraOrder.length > 0 && deps.catalog.lockExtras) await deps.catalog.lockExtras(extraOrder, tx)

        // The default client cannot be deleted: only an explicitly chosen one is locked and checked.
        if (command.id && command.id !== defaultClientId && await deps.lookups.clientDeleted?.(String(command.id), tx)) {
          const message = 'El cliente de esta venta fue eliminado. Quítalo o elige otro y vuelve a cobrar: no se registró la venta.'

          throw new SaleAbort(saleFailure(message, [{ message, path: ['id'], type: 'client.deleted' }]))
        }
        const preparedPayment = payment ? await payment.prepare(tx) : null

        if (tableId) {
          // The tenant schema comes from the authenticated session, so a table of another
          // store simply does not exist here.
          saleTable = await deps.tables.findActive(tableId, tx)
          if (!saleTable) throw new SaleAbort(tableFailure('La mesa no existe o está inactiva', 'table.invalid'))
          // The tab's committed units are taken now, before the lines decrement stock.
          if (tableSessionId && deps.tableSessions) {
            const consumed = await deps.tableSessions.consume({ sessionId: tableSessionId, tableId: saleTable.tableId }, tx)

            assertOpenOrderLicense(consumed?.openedAt)
          }
          if (tableSessionId && deps.tableSessions?.groupName) groupTableName = await deps.tableSessions.groupName(tableSessionId, tx)
          // A direct sale on a table with an open tab would charge outside the tab (the tab stays
          // open with the same consumption): it must be charged from the tab.
          if (!tableSessionId && deps.tableSessions?.hasOpenTab && await deps.tableSessions.hasOpenTab(saleTable.tableId, tx)) {
            throw new SaleAbort(tableFailure(`${saleTable.tableName ?? 'La mesa'} tiene una cuenta abierta: cóbrala desde la cuenta de la mesa`, 'table.session.open', 'tableId'))
          }
        }
        // POS waitlist order being charged: consume its stock reservation and mark it
        // COMPLETED BEFORE the lines decrement stock (it must not compete with itself).
        // Same transaction: if the sale rolls back, the order and its reservation stay.
        const pendingSaleId = typeof command.pendingSaleId === 'string' ? command.pendingSaleId.trim() : ''

        // Una venta cobra una sola cuenta: con las dos, la orden en espera se cerraría sin haberse cobrado.
        if (pendingSaleId && tableSessionId) {
          throw new SaleAbort(tableFailure('Esta venta trae a la vez la cuenta de una mesa y un pedido en espera: no se registró. Vacía el carrito y cobra cada uno por separado', 'sale.accounts.conflict'))
        }
        if (pendingSaleId && deps.pendingSales) {
          const completed = await deps.pendingSales.complete({ id: pendingSaleId, saleReference: String(command.pCodeRef), actorId: actor.userId ?? 'unknown', expectedVersion: command.expectedPendingSaleVersion ?? null }, tx)

          pendingDiscountBy = completed?.discountSavedBy ?? null
          assertOpenOrderLicense(completed?.openedAt)
        }
        const deliveryInput = command.delivery ? deps.delivery.validateQuote(command.delivery) : null

        if (!deliveryInput && (Number(command.valueDelivery ?? 0) !== 0 || command.expectedCheckoutTotal != null)) {
          throw new SaleAbort(saleFailure('Selecciona la modalidad de entrega antes de cobrar'))
        }
        if (deliveryInput && (!actor.userId || deliveryInput.expectedRevision == null || command.expectedCheckoutTotal == null)) {
          throw new SaleAbort(saleFailure('Cotización de entrega y usuario requeridos'))
        }
        const deliveryTerms = deliveryInput ? await deps.delivery.quote(deliveryInput, tx) : null

        if (deliveryTerms) assertClientMoney(displayMinor(String(deliveryTerms.posChargeMinor)), command.valueDelivery ?? 0, 'delivery.posCharge')
        const financialTerms = deliveryTerms ? deliveryTermsFromMinor(deliveryTerms as never) : null
        const pricingRows: PricingRow[] = []
        const lineTaxes: Array<{ soldPid: string; shoppingCartId: string; tax: LineTax; eaId: string | null; taxSource: string | null; free: boolean }> = []
        // Catalog reads are memoized per sale: the products and extras were locked above, so they
        // cannot change inside this transaction, and a sale with thousands of lines of the same
        // product reads it once instead of once per line.
        const memo = <V>(cache: Map<string, Promise<V>>, key: string, load: () => Promise<V>): Promise<V> => {
          let value = cache.get(key)

          if (!value) { value = load(); cache.set(key, value) }

          return value
        }
        const products = new Map<string, ReturnType<typeof deps.catalog.getProduct>>()
        const optionalRules = new Map<string, Promise<unknown>>()
        const extrasOf = new Map<string, ReturnType<typeof deps.catalog.getExtras>>()
        const origins = lines.map(({ item }) => parseStockOrigin(item.stockOrigin))

        if (deps.stock.announceDemands && origins.some(origin => origin !== null)) {
          const demands: Array<{ pId: string; quantity: number; stockOrigin: string | null }> = []

          for (const [index, { item, quantity }] of lines.entries()) {
            const recipe = deps.recipes ? await deps.recipes.explode(String(item.pId), quantity, tx) : null

            if (recipe) demands.push(...recipe.map(ingredient => ({ pId: ingredient.ingredientId, quantity: ingredient.qty, stockOrigin: null })))
            else demands.push({ pId: String(item.pId), quantity, stockOrigin: origins[index] })
          }
          deps.stock.announceDemands(demands, tx)
        }
        for (const [index, { item, quantity, isFree, sellableExtras }] of lines.entries()) {
          // Price always comes from the catalog inside the transaction, never from the client.
          const catalogProduct = await memo(products, String(item.pId), () => deps.catalog.getProduct(String(item.pId), tx))
          // Corrección de una venta: lo que ya estaba conserva sus condiciones; el catálogo de hoy no las cambia.
          const sold = deps.soldLine?.(index) ?? null
          const { name } = catalogProduct
          const unitPrice = sold?.unitPrice ?? catalogProduct.unitPrice
          // Resolved against the LOCKED product. Extras share their line's tax (the engine applies
          // it over the line net). Tabs charge this same catalog price, so the tax follows it.
          const productTax = { taxCode: catalogProduct.taxCode ?? null, priceIncludesTax: catalogProduct.priceIncludesTax ?? null, vat: catalogProduct.vat as never }
          // R5.09 (MON-14): with taxes enabled no line goes without snapshot; one without category
          // (own or store default) is NO_GRAVADO so it counts in taxBase.
          const classified = !sold && deps.taxes && taxProfile
            ? deps.taxes.resolveLineTax({ product: productTax, category: catalogProduct.category ?? null, store: taxProfile, at: taxAt })
            : null
          // D-13 (RT-03-04): the unclassified NO_GRAVADO fallback is marked UNCLASSIFIED in the snapshot.
          const unclassified = !sold && !classified && deps.taxes && taxProfile?.taxEnabled
            ? deps.taxes.resolveLineTax({ product: { ...productTax, taxCode: 'NO_GRAVADO' }, store: taxProfile, at: taxAt })
            : null
          const resolved = classified ?? (unclassified ? { ...unclassified, source: 'UNCLASSIFIED' as const } : null)
          const lineTax = sold ? sold.tax : resolved ? toEngineTax(resolved) : null

          if (deps.catalog.getOptionalRules && !sold) {
            const getRules = deps.catalog.getOptionalRules.bind(deps.catalog)
            const rules = await memo(optionalRules, String(item.pId), () => getRules(String(item.pId), tx)) as Awaited<ReturnType<typeof getRules>>
            const selectionError = findOptionalSelectionError(rules, item.dataOptional as never)

            if (selectionError) throw new SaleAbort(saleFailure(selectionError))
          }
          const effectivePrice = isFree ? 0 : unitPrice
          const currentExtras = await memo(extrasOf, `${String(item.pId)}|${JSON.stringify(sellableExtras ?? null)}`,
            () => deps.catalog.getExtras(String(item.pId), sellableExtras, tx))
          const catalogExtras = sold ? currentExtras.map(extra => ({ ...extra, extraPrice: sold.extraPrices.get(extra.exPid) ?? extra.extraPrice })) : currentExtras
          // 2.4: la salida de inventario apunta a la venta que la originó (su referencia: el id aún no existe).
          const stockSource = { type: SALE_STOCK_SOURCE, id: String(command.pCodeRef) }

          await identifyShortfall(deps.stock.decrementProduct(item.pId, quantity, tx, origins[index] ? { ...stockSource, stockOrigin: origins[index] } : stockSource), 'PRODUCT', name)
          for (const extra of catalogExtras) await identifyShortfall(deps.stock.decrementExtra(extra.exPid, extra.quantity, tx, stockSource), 'EXTRA', extra.extraName)
          // F11: el costo sale de la capa al promedio y queda congelado para la venta (mismo commit).
          const recipe = deps.recipes ? await deps.recipes.explode(String(item.pId), quantity, tx) : null

          if (recipe) {
            // El plato no controla stock (su decremento es nulo); salen los insumos y su costo se atribuye al plato.
            for (const ingredient of recipe) {
              await identifyShortfall(deps.stock.decrementProduct(ingredient.ingredientId, ingredient.qty, tx, stockSource), 'PRODUCT', ingredient.ingredientName)
              await deps.costing?.issue({ unitType: 'PRODUCT', unitId: ingredient.ingredientId }, ingredient.qty, pCodeRefOf(command), tx, { productId: String(item.pId), recipeId: ingredient.recipeId })
            }
          } else {
            await deps.costing?.issue({ unitType: 'PRODUCT', unitId: String(item.pId) }, quantity, pCodeRefOf(command), tx)
          }
          for (const extra of catalogExtras) await deps.costing?.issue({ unitType: 'EXTRA', unitId: String(extra.exPid) }, extra.quantity, pCodeRefOf(command), tx)

          const timestamp = new Date()
          const cart = await deps.cart.createLine({
            idStore, pId: item.pId, shoppingCartRefCode: command.shoppingCartRefCode, priceProduct: effectivePrice,
            ...(sold ? { catalogPrice: sold.unitPrice } : {}),
            free: isFree, cantProducts: quantity, idUser: item.idUser, comments: item.comments, id: command.id,
            refCodePid: item.refCodePid, sState: LINE_ACTIVE, pCodeRef: command.pCodeRef, createdAt: timestamp, updatedAt: timestamp
          }, tx)

          if (!cart?.success || !cart.data?.pId) throw new SaleAbort(saleFailure(cart?.message ?? 'Failed to create shopping cart line'))

          // The sold pId is the line snapshot, not necessarily the catalog pId.
          const soldPid = cart.data.pId
          const soldExtras = catalogExtras.map(extra => ({
            originalExPid: extra.exPid, exPid: uuidv4(), idStore, pCodeRef: command.pCodeRef,
            extraName: extra.extraName, extraPrice: extra.extraPrice, pId: soldPid, quantity: extra.quantity
          }))

          if (soldExtras.length > 0) {
            const extrasResult = await deps.cart.createSoldExtras(soldExtras, tx)

            if (!extrasResult?.success) throw new SaleAbort(saleFailure(extrasResult?.message ?? 'Failed to create sold extras'))
          }
          if (!cart.data.shoppingCartId) throw new SaleAbort(saleFailure('Missing persisted shopping cart identifier'))
          if (lineTax) lineTaxes.push({ soldPid: String(soldPid), shoppingCartId: String(cart.data.shoppingCartId), tax: lineTax, eaId: sold ? sold.eaId : catalogProduct.category?.eaId ?? null, taxSource: sold ? sold.taxSource : resolved?.source ?? null, free: isFree })
          pricingRows.push({
            shoppingCartId: String(cart.data.shoppingCartId), idStore,
            priceProduct: effectivePrice, cantProducts: quantity, free: isFree,
            ...(lineTax ? { tax: lineTax } : {}),
            products: { ProPrice: unitPrice, free: isFree, dataExtra: soldExtras }
          } as PricingRow)

          const optionals = item.dataOptional || []

          if (optionals.length > 0) {
            const optionalsResult = await deps.cart.createSoldOptionals(
              optionals.map(optional => ({ ...optional, pCodeRef: command.pCodeRef, idStore, pId: soldPid })), tx)

            if (!optionalsResult?.success) throw new SaleAbort(saleFailure(optionalsResult?.message ?? 'Failed to create sold optionals'))
          }
        }

        const { id, change, discount, valueDelivery, payId, shoppingCartRefCode, pCodeRef, tip = 0 } = command
        const pricing = calculateSalePricing(pricingRows, {
          discount, tip, change, totalProductsPrice: command.totalProductsPrice,
          valueDelivery: deliveryTerms ? displayMinor(String(deliveryTerms.posChargeMinor)) : valueDelivery,
          deliveryTerms: financialTerms
        } as Parameters<typeof calculateSalePricing>[1])
        const { header, discount: discountInput } = pricing

        committedTotal = String(pricing.totals.settlement.checkoutTotal)
        assertDiscountAuthority(discountAuthority, {
          hasFree, discount: discountInput, eligibleMinor: cents(pricing.totals.exact.discountableSubtotal, 'discountableSubtotal')
        })
        // Sanity cap: tip <= netTotal (net merchandise after discounts, INCLUDING any added tax). The tip
        // itself stays outside the tax base.
        if (cents(header.tip, 'tip') > cents(pricing.totals.exact.netTotal, 'netTotal')) {
          throw new SaleAbort(saleFailure('La propina no puede superar el valor de la compra', [{ message: 'tip exceeds net merchandise', path: ['tip'], type: 'tip.exceeds_net' }]))
        }
        if (deliveryTerms) assertClientMoney(pricing.totals.settlement.checkoutTotal, command.expectedCheckoutTotal, 'checkout.total')
        // TAX-2.3: no line taxed (store disabled or every line null) → the sale is exactly as before.
        const lineTaxHeader = lineTaxes.length > 0 ? this.taxHeader(pricing.totals) : null
        // H5: domicilio PROPIO gravado (default de la tienda o, C5, la tarifa del pedido), siempre incluido (el cobro no
        // cambia). Solo en ventas con desglose fiscal; el de terceros (thirdPartyPayable) nunca.
        const settlement = pricing.totals.settlement
        const deliveryTax = lineTaxHeader && taxProfile && deps.taxes
          ? resolveDeliveryTax({
            store: taxProfile,
            at: taxAt,
            ownDelivery: settlement?.classification === 'CLASSIFIED' ? settlement.deliveryRevenue : null,
            resolve: input => deps.taxes!.resolveLineTax(input),
            // C5: en comercio el domicilio sigue la tarifa del pedido (art. 447 ET). Las cortesías no cuentan:
            // solo lo cobrado define la tarifa. Sin ninguna línea cobrada no hay pedido que seguir: default de la tienda.
            cartTaxes: lines.every(line => line.isFree) ? null : lineTaxes.filter(line => !line.free).map(line => line.tax)
          })
          : null
        // taxIncludedTotal sigue siendo solo mercancía; la porción del domicilio va en taxDeliveryTotal.
        const taxHeader = lineTaxHeader && deliveryTax
          ? { ...lineTaxHeader, taxDeliveryTotal: deliveryTax.amount, taxDeliveryCode: deliveryTax.code }
          : lineTaxHeader

        if (taxHeader && deps.taxes) await deps.taxes.recordLineTaxes(lineSnapshots(lineTaxes, pricing.totals, pCodeRef), tx)
        // Persisted snapshots must reconcile before the transaction commits.
        const soldRows = await deps.catalog.readSoldRows(String(shoppingCartRefCode), pCodeRef, tx)

        assertSoldRows(pricingRows, soldRows)
        verifySalePricing(soldRows, header, discountInput, financialTerms, taxHeader?.taxAddedTotal ?? null)

        const timestamp = new Date()
        const sale = {
          id: id ?? defaultClientId,
          tableId: saleTable?.tableId ?? null,
          tableNameSnapshot: groupTableName ?? saleTable?.tableName ?? null,
          tableSectionSnapshot: saleTable?.section ?? null,
          tableSessionId,
          idStatus: concludedStatusId,
          idStore,
          pSState: LINE_ACTIVE,
          shoppingCartRefCode,
          locationUser: '',
          // Columna heredada (INTEGER en el modelo; antes un porcentaje): el objeto {type, value} quedaba como
          // "[object Object]" (SQLite) o puede rechazarse en Postgres. El descuento vive en discountType/Value/Amount y netTotal.
          discount: null,
          ...header,
          // D-12: quién aplicó la cortesía o el descuento: quien la guardó en el pendiente, o si no quien cobra
          // (venta directa: aplica y cobra la misma persona; la mesa no admite cortesías ni descuentos).
          discountAppliedBy: hasFree || (discountInput?.value ?? 0) > 0 ? pendingDiscountBy ?? actor.userId : null,
          ...(taxHeader ?? {}),
          pCodeRef,
          payId,
          pickUp: this.pickUp(deliveryTerms),
          channel: Channel.store,
          createdAt: timestamp,
          updatedAt: timestamp
        }
        const { errors, value } = deps.validation.header(sale)

        if (errors) throw new SaleAbort(saleFailure('Validation error', errors))

        // The validator may otherwise coerce, strip or round decimal inputs.
        assertSaleHeader(header, value)
        assertDiscountHeader(discountInput, value)
        assertTaxHeader(taxHeader, value)
        creatingHeader = true
        const result = await deps.orders.create(value, tx)

        if (!result?.success || !result.data) {
          const message = result?.message ?? 'Failed to create order status type'

          throw new SaleAbort({ success: false, message, data: result?.data ?? null, errors: [] }, isUniqueViolation(message))
        }
        // The persisted entity must echo the exact header.
        assertSaleHeader(header, result.data)
        assertDiscountHeader(discountInput, result.data)
        assertTaxHeader(taxHeader, result.data)
        if (taxHeader && deps.taxes) {
          await deps.taxes.recordSaleTaxLines({ saleId: String(result.data.stPId), pCodeRef, idStore, rows: taxRowsWithActivity(mergeDeliveryTax(pricing.totals.taxSummary ?? [], deliveryTax), lineTaxes.map(line => ({ code: line.tax.code, eaId: line.eaId }))) }, tx)
        }
        await deps.costing?.post({ saleRef: pCodeRef, saleId: String(result.data.stPId), actorId: actor.userId ?? 'unknown' }, tx)
        if (deliveryInput && deliveryTerms) await this.recordDelivery(result.data, deliveryInput, deliveryTerms, pCodeRef, actor, tx)
        if (tableSessionId && saleTable && deps.tableSessions) {
          // Closing the tab is part of the sale: if it fails, nothing (stock, cash, accounting) is kept.
          const settled = await deps.tableSessions.settle({
            sessionId: tableSessionId,
            tableId: saleTable.tableId,
            expectedVersion: command.expectedTableSessionVersion ?? null,
            saleId: String(result.data.stPId),
            saleReference: pCodeRef,
            saleTotal: String(pricing.totals.settlement.checkoutTotal),
            lines: settledLines(lines),
            actorId: actor.userId
          }, tx)

          settledVersion = settled.version
          settledEvents = settled.events ?? []
        }
        if (payment && preparedPayment) {
          // The authoritative checkout total is in decimal COP, not minor units.
          await payment.record(preparedPayment, String(result.data.stPId), pricing.totals.settlement.checkoutTotal,
            header.change, pricing.totals.settlement)
        }

        // Obligación fiscal en el mismo commit: solo se anota; numerar, firmar y transmitir ocurre después.
        await deps.recordFiscalIntent?.({ saleId: String(result.data.stPId), reference: pCodeRef }, tx)

        return result as ServiceResult<PersistedSale> & { data: PersistedSale }
      })

      // Only reached after commit.
      await deps.publishSale({ id: String(created.data.id ?? ''), idStore, pCodeRef: String(created.data.pCodeRef ?? '') })
      if (deps.notifySale && committedTotal !== null) {
        // Fire and forget: a slow or failing notice never delays nor fails the committed sale.
        deps.notifySale({ idStore, pCodeRef: String(created.data.pCodeRef ?? ''), total: committedTotal })
      }
      // Assigned inside the transaction callback (TS cannot see it).
      const committedTable = saleTable as SaleTable | null

      if (committedTable && deps.publishTableSale) {
        await deps.publishTableSale({
          storeId: idStore,
          tableId: committedTable.tableId,
          sessionId: tableSessionId,
          saleId: String(created.data.stPId ?? ''),
          saleReference: String(created.data.pCodeRef ?? ''),
          version: settledVersion,
          actorId: actor.userId,
          sessionEvents: settledEvents
        })
      }

      return created as SaleResult
    } catch (error) {
      return this.classifyFailure(error, command, payment, creatingHeader, verifyReplay)
    }
  }

  /** TAX-2.3 header snapshot (decimal strings from the engine's exact outputs). */
  private taxHeader (totals: { exact: { taxIncluded?: string; taxAdded?: string }; taxSummary?: readonly unknown[] }) {
    const { taxIncluded, taxAdded } = totals.exact

    if (taxIncluded === undefined || taxAdded === undefined) throw new SaleAbort(saleFailure('El motor no devolvió el desglose fiscal'))
    // H4: una cabecera v1 sin filas en sale_tax_lines deja reporte y contabilidad en vacío (motor < 16 instalado).
    if (!totals.taxSummary?.length) throw new SaleAbort(saleFailure('El motor no devolvió el desglose fiscal por tarifa (taxSummary); verifica exact-cart-totals >= 16'))

    return { taxEngineVersion: TAX_ENGINE_VERSION, taxIncludedTotal: taxIncluded, taxAddedTotal: taxAdded }
  }

  /** Validates every line before any inventory lock is taken. */
  private prepareLines (items: SaleLineInput[], userId: string | null) {
    return items.map(item => {
      const selectedExtras = Array.isArray(item.dataExtra)
        ? item.dataExtra.filter(extra => {
          if (extra?.quantity == null || Number(extra.quantity) === 0) return false
          positiveQuantity(extra.quantity, 'extra.quantity')

          return true
        })
        : item.dataExtra
      const errors = this.deps.validation.line({ ...item, dataExtra: selectedExtras }, userId)

      if (errors) throw new SaleAbort(saleFailure('Validation error', errors))
      const quantity = positiveQuantity(item.cantProducts, `product ${item.pId}.quantity`)

      return { item, quantity, isFree: item.free === true, sellableExtras: normalizeSellableExtras(selectedExtras as never, quantity) }
    })
  }

  private pickUp (terms: DeliveryTerms | null): number {
    if (!terms || terms.mode === 'NONE') return PickUpMethod.inStorePickup

    return terms.providerType === 'OWN' ? PickUpMethod.storeDelivery : PickUpMethod.delivery
  }

  private async recordDelivery (sale: PersistedSale, input: Parameters<RegisterSaleDeps['delivery']['quote']>[0],
    terms: DeliveryTerms, pCodeRef: string, actor: SaleActor, tx: unknown): Promise<void> {
    const saleId = sale.stPId

    if (!saleId) throw new SaleAbort(saleFailure('No se encontró la clave de la venta registrada'))
    await this.deps.delivery.record({ saleId, saleReference: pCodeRef, delivery: input, actor: actor.userId! }, tx)
    const recorded = await this.deps.delivery.getSaleDelivery(pCodeRef, tx)

    if (!recorded || recorded.saleId !== saleId || recorded.idStore !== this.deps.storeId || recorded.methodId !== terms.methodId ||
      recorded.methodRevision !== terms.methodRevision || recorded.mode !== terms.mode || recorded.policyVersion !== terms.policyVersion) {
      throw new SaleAbort(saleFailure('El snapshot persistido no coincide con la cotización'))
    }
    for (const k of DELIVERY_MONEY_FIELDS) {
      if (recorded[k] !== terms[k]) throw new SaleAbort(saleFailure('El snapshot de entrega no coincide con la cotización'))
    }
  }

  /** Runs OUTSIDE the transaction: Sequelize already rolled back before any re-read of a concurrent winner. */
  private async classifyFailure (error: unknown, command: RegisterSaleCommand, payment: SalePaymentPort | null,
    creatingHeader: boolean, verifyReplay: () => Promise<SaleResult | null>): Promise<SaleResult> {
    const { deps } = this
    const mayBeRetry = (error instanceof SaleAbort && error.recheckIdempotency) ||
      (creatingHeader && isUniqueViolation(error)) || error instanceof InsufficientStockError

    if (deps.financialEnabled && payment) {
      // A concurrent winner, lost response or legacy sale is never success
      // unless the exact original payment can be independently verified.
      try {
        const replay = await verifyReplay()

        if (replay) return replay
      } catch {
        LogWarning('registerSalesStore: no se pudo verificar la evidencia del pago original')

        return saleFailure('Verifica el pago original: la evidencia no existe o no coincide')
      }
      if ((error instanceof SaleAbort && error.recheckIdempotency) || (creatingHeader && isUniqueViolation(error)) ||
        (error instanceof CashError && error.code === 'IDEMPOTENCY_CONFLICT')) {
        return saleFailure('Verifica el pago original antes de intentar otro cobro')
      }
    }
    if (!deps.financialEnabled && mayBeRetry) {
      const winner = await deps.orders.findByReference(command.pCodeRef)

      if (winner?.success && winner.data) {
        LogInfo(`registerSalesStore: retry resolved for ${command.pCodeRef}`)

        return existingSale(winner.data)
      }
    }
    if (error instanceof SaleAbort) return error.response
    if (error instanceof InsufficientStockError) {
      const { pId, requested, available, reserved = 0, blocked = 0, onHand, unitType, name } = error.payload

      LogWarning(`registerSalesStore: stock insuficiente ${unitType ?? 'unidad'} pId=${pId} pedido=${requested} disponible=${available} comprometido=${reserved}`)
      const missing = requested - available
      // Sin unidades físicas para cobrar la cuenta (faltante aprobado): se dice cuántas faltan.
      const message = `${shortfallMessage({ available, reserved, blocked, name: name?.trim() || 'este producto' })}${available > 0 && requested > (onHand ?? requested) ? ` ${missing === 1 ? 'Falta 1' : `Faltan ${missing}`} para completar el pedido.` : ''}`

      // The cart is kept by the POS: the structured context lets it point at the line and fix the quantity.
      return saleFailure(message, [{
        message, path: ['input', 'pId'], type: 'stock.insufficient',
        context: { key: 'pId', label: 'pId', value: requested, limit: available, pId, reserved, blocked, onHand: onHand ?? null, unitType: unitType ?? null, name: name?.trim() || null }
      }])
    }
    // El lote elegido ya no cubre la línea: la venta se revirtió completa y se puede reintentar con otro o sin elegir.
    if (error instanceof InventoryLotError) return saleFailure(error.message, [{ message: error.message, path: ['input', 'stockOrigin'], type: error.code }])
    if (error instanceof StockValidationError) {
      LogDanger(`registerSalesStore: error de validación de stock: ${error.message}`)

      return saleFailure(error.message, [{ message: error.message, path: ['input', 'pId'], type: 'stock.validation' }])
    }
    if (error instanceof CashError) {
      return saleFailure(error.message, [{ message: error.message, path: ['paymentInput'], type: error.code }])
    }
    // The table session rejected the settlement (changed concurrently, prices changed, other
    // table…): the whole transaction rolled back, so this is a definitive, retryable rejection.
    if (isTableSessionError(error)) {
      return saleFailure(error.message, [{ message: error.message, path: ['tableSessionId'], type: error.code }])
    }
    // The fiscal catalog could not resolve a line's tax (unknown code / no rate in force): rolled
    // back before any charge, so this is definitive (never the ambiguous "verify payment").
    if (error instanceof Error && error.name === 'TaxResolutionError') {
      LogWarning(`registerSalesStore: impuesto no resuelto: ${error.message}`)

      return saleFailure(`La venta no se registró: ${error.message}`, [{ message: error.message, path: ['input', 'pId'], type: 'tax.resolution' }])
    }
    // H7: the POS total no longer matches (prices/taxes changed since it loaded the catalog): rolled
    // back before any charge, so this is definitive and retryable once the POS refreshes.
    if (error instanceof Error && error.name === 'PricingMismatchError') {
      LogWarning(`registerSalesStore: total del POS desactualizado: ${error.message}`)

      return saleFailure(`La venta no se registró: ${error.message}`, [{ message: error.message, path: ['input'], type: 'pricing.mismatch' }])
    }
    // RT-06-04: invalid sale data (quantity, discount, money, missing product or total) is rejected before any
    // write commits: definitive and retryable once corrected, never the ambiguous "verify the original payment".
    if (error instanceof Error && error.name === 'SaleValidationError') {
      LogWarning(`registerSalesStore: datos de la venta inválidos: ${error.message}`)
      const code = (error as { code?: unknown }).code

      return saleFailure(`La venta no se registró: ${error.message}`, [{ message: error.message, path: ['input'], type: typeof code === 'string' ? code : 'sale.validation' }])
    }
    // The waitlist order cannot be charged by this employee (or changed): rolled back, definitive.
    if (error instanceof Error && error.name === 'PendingSaleError') {
      const code = String((error as { code?: unknown }).code ?? 'PENDING_SALE')
      const chargedBy = (error as { saleReference?: unknown }).saleReference

      return saleFailure(error.message, [{
        message: error.message, path: ['pendingSaleId'], type: `pendingSale.${code}`,
        // Reference of the sale that already charged the order: the POS shows it and never recharges by itself.
        ...(typeof chargedBy === 'string' ? { context: { key: 'saleReference', label: chargedBy } } : {})
      }])
    }
    // An accounting rule rejected the sale inside the transaction: nothing was persisted,
    // so this is a definitive rejection and the POS may retry once the cause is fixed.
    if (error instanceof AccountingError) {
      LogDanger(`registerSalesStore: rechazada por contabilidad (${error.code})`)

      return saleFailure(`La venta no se registró: ${error.message}`, [{ message: error.message, path: ['paymentInput'], type: error.code }])
    }
    // A write refused by a full drive never commits, and the replay above found no sale: definitive, not ambiguous.
    if (isDiskFull(error)) {
      LogDanger(`registerSalesStore: disco lleno: ${errorMessage(error)}`)

      return saleFailure(DISK_FULL_MESSAGE, [{ message: DISK_FULL_MESSAGE, path: ['input'], type: 'storage.full' }])
    }
    if (deps.financialEnabled) {
      // Unexpected infrastructure or commit errors are ambiguous to the POS.
      // This wording is recognized by classifySaleResponse in pkg-hook.
      const kind = error instanceof Error ? error.name : typeof error
      const code = (error as { code?: unknown } | null)?.code

      LogDanger(`registerSalesStore: resultado financiero no verificado [${kind}${code ? ` ${String(code)}` : ''}] ${errorMessage(error)}`)

      return saleFailure('Verifica el pago original: no fue posible confirmar el resultado')
    }
    LogDanger(`Error in registerSalesStore: ${errorMessage(error)}`)

    return saleFailure(errorMessage(error))
  }
}

/** Boundary money check (same rule as the pricing policy) as a definitive message, or null. */
function invalidMoney (value: unknown, label: string): string | null {
  try { cents(value, label)

 return null } catch (error) { return errorMessage(error) }
}

/** Per-line fiscal snapshot from the engine's line detail (computed after the global discount split). */
function lineSnapshots (lineTaxes: ReadonlyArray<{ soldPid: string; shoppingCartId: string; tax: LineTax; eaId: string | null; taxSource: string | null }>,
  totals: { lines?: ReadonlyArray<{ id: string; tax?: Parameters<typeof toSoldTaxSnapshot>[1] }> }, pCodeRef: string): Array<{ soldPid: string; pCodeRef: string; snapshot: SoldTaxSnapshot }> {
  const byId = new Map((totals.lines ?? []).map(line => [line.id, line]))

  return lineTaxes.map(({ soldPid, shoppingCartId, tax, eaId, taxSource }) => {
    const detail = byId.get(shoppingCartId)?.tax

    if (!detail) throw new SaleAbort(saleFailure('El motor no devolvió el impuesto de una línea'))

    return { soldPid, pCodeRef, snapshot: { ...toSoldTaxSnapshot(tax, detail), ...frozenTaxCategory(detail.code), eaId, taxSource } }
  })
}

/** The validated sale lines as product/extra quantities, to compare with a table session. */
function settledLines (lines: Array<{ item: SaleLineInput; quantity: number; sellableExtras: unknown }>): SettledLine[] {
  return lines.map(({ item, quantity }) => ({
    pId: String(item.pId),
    quantity,
    extras: (Array.isArray(item.dataExtra) ? item.dataExtra : [])
      .filter(extra => extra?.exPid != null && Number(extra.quantity ?? 0) > 0)
      .map(extra => ({ exPid: String(extra.exPid), quantity: Number(extra.quantity) }))
  }))
}
