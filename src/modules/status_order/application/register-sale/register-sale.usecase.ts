import { v4 as uuidv4 } from 'uuid'
import { deliveryTermsFromMinor } from 'exact-cart-totals'

import { AccountingError } from '@modules/accounting/domain/journal'
import { CashError, requireRule } from '@modules/cash_management/domain/services/cash-money'
import { displayMinor } from '@modules/delivery/domain/services/delivery-money'
import { InsufficientStockError, StockValidationError } from '@modules/stock/domain/errors/errors'
import { shortfallMessage } from '@modules/stock/domain/inventory-reservation'
import { Channel } from '@shared/constants/channel'
import { PickUpMethod } from '@shared/constants/typePickUp'
import { LogDanger, LogInfo, LogWarning } from '@shared/utils/logger.utils'

import { normalizeSellableExtras } from '../order-total'
import { assertSoldRows, calculateSalePricing, type PricingRow, verifySalePricing } from '../sale-pricing'
import { assertDiscountHeader, assertSameMoney, assertSaleHeader, positiveQuantity } from '../sale-pricing-policy'
import type {
  DeliveryTerms, PersistedSale, RegisterSaleCommand, RegisterSaleDeps, SaleActor, SaleLineInput,
  SalePaymentPort, SaleResult, SaleTable, ServiceResult, SettledLine
} from './register-sale.ports'

/** Shopping-cart row state for a live sale line (StateShoppingCart.ACTIVE). */
const LINE_ACTIVE = 1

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

const existingSale = (data: unknown): SaleResult => ({ success: true, message: 'Sale already registered', data, errors: [] })

/** Thrown inside the transaction to roll the whole sale back with a business response. */
export class SaleAbort extends Error {
  constructor (readonly response: SaleResult, readonly recheckIdempotency = false) {
    super(response.message)
    this.name = 'SaleAbort'
  }
}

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
    let settledVersion: number | null = null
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
      if (typeof command.pCodeRef !== 'string' || !command.pCodeRef.trim()) return saleFailure('Code sale reference is required')
      if (typeof command.shoppingCartRefCode !== 'string' || !command.shoppingCartRefCode.trim()) {
        return saleFailure('Shopping cart reference is required')
      }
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

      if (deps.financialEnabled) {
        payment = deps.createPayment()
        const replay = await verifyReplay()
        if (replay) return replay
      } else {
        // Never ignore a financial request, even when a store has been disabled.
        if (command.cashSessionId != null || command.paymentInput != null) {
          return saleFailure('Verifica el pago original: la gestión de caja no está habilitada')
        }
        // Compatibility only for explicitly disabled stores.
        const previous = await deps.orders.findByReference(command.pCodeRef)
        if (previous?.success && previous.data) return existingSale(previous.data)
      }
      // The tenant UNIQUE constraint on pCodeRef remains the final guarantee.

      const lines = this.prepareLines(command.input, actor.userId)
      const [concludedStatusId, defaultClientId] = await Promise.all([
        deps.lookups.concludedStatusId(),
        deps.lookups.defaultClientId()
      ])

      const created = await deps.runInTransaction(async tx => {
        // Lock every product first, in a deterministic order (sorted pId), with a write.
        // Cart order would let A+B vs B+A deadlock on Postgres; starting with a write also
        // keeps SQLite from failing to upgrade a read snapshot when several registers sell.
        const lockOrder = [...new Set(lines.map(({ item }) => String(item.pId)))].sort()
        await deps.catalog.lockProducts(lockOrder, tx)
        // Then ALL extras of the sale, sorted (products → extras): no per-line order inversions.
        const extraOrder = [...new Set(lines.flatMap(({ item }) => (Array.isArray(item.dataExtra) ? item.dataExtra : [])
          .filter(extra => extra?.exPid != null && Number(extra.quantity ?? 0) > 0).map(extra => String(extra.exPid))))].sort()
        if (extraOrder.length > 0 && deps.catalog.lockExtras) await deps.catalog.lockExtras(extraOrder, tx)

        const preparedPayment = payment ? await payment.prepare(tx) : null
        if (tableId) {
          // The tenant schema comes from the authenticated session, so a table of another
          // store simply does not exist here.
          saleTable = await deps.tables.findActive(tableId, tx)
          if (!saleTable) throw new SaleAbort(tableFailure('La mesa no existe o está inactiva', 'table.invalid'))
          // The tab's committed units are taken now, before the lines decrement stock.
          if (tableSessionId && deps.tableSessions) await deps.tableSessions.consume({ sessionId: tableSessionId, tableId: saleTable.tableId }, tx)
        }
        const deliveryInput = command.delivery ? deps.delivery.validateQuote(command.delivery) : null
        if (!deliveryInput && (Number(command.valueDelivery ?? 0) !== 0 || command.expectedCheckoutTotal != null)) {
          throw new SaleAbort(saleFailure('Selecciona la modalidad de entrega antes de cobrar'))
        }
        if (deliveryInput && (!actor.userId || deliveryInput.expectedRevision == null || command.expectedCheckoutTotal == null)) {
          throw new SaleAbort(saleFailure('Cotización de entrega y usuario requeridos'))
        }
        const deliveryTerms = deliveryInput ? await deps.delivery.quote(deliveryInput, tx) : null
        if (deliveryTerms) assertSameMoney(displayMinor(String(deliveryTerms.posChargeMinor)), command.valueDelivery ?? 0, 'delivery.posCharge')
        const financialTerms = deliveryTerms ? deliveryTermsFromMinor(deliveryTerms as never) : null

        const pricingRows: PricingRow[] = []
        for (const { item, quantity, isFree, sellableExtras } of lines) {
          // Price always comes from the catalog inside the transaction, never from the client.
          const { unitPrice } = await deps.catalog.getProduct(String(item.pId), tx)
          const effectivePrice = isFree ? 0 : unitPrice
          const catalogExtras = await deps.catalog.getExtras(String(item.pId), sellableExtras, tx)
          await deps.stock.decrementProduct(item.pId, quantity, tx)
          for (const extra of catalogExtras) await deps.stock.decrementExtra(extra.exPid, extra.quantity, tx)

          const timestamp = new Date()
          const cart = await deps.cart.createLine({
            idStore, pId: item.pId, shoppingCartRefCode: command.shoppingCartRefCode, priceProduct: effectivePrice,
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
          pricingRows.push({
            shoppingCartId: String(cart.data.shoppingCartId), idStore,
            priceProduct: effectivePrice, cantProducts: quantity, free: isFree,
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
        if (deliveryTerms) assertSameMoney(pricing.totals.settlement.checkoutTotal, command.expectedCheckoutTotal, 'checkout.total')
        // Persisted snapshots must reconcile before the transaction commits.
        const soldRows = await deps.catalog.readSoldRows(String(shoppingCartRefCode), pCodeRef, tx)
        assertSoldRows(pricingRows, soldRows)
        verifySalePricing(soldRows, header, discountInput, financialTerms)

        const timestamp = new Date()
        const sale = {
          id: id ?? defaultClientId,
          tableId: saleTable?.tableId ?? null,
          tableNameSnapshot: saleTable?.tableName ?? null,
          tableSectionSnapshot: saleTable?.section ?? null,
          tableSessionId,
          idStatus: concludedStatusId,
          idStore,
          pSState: LINE_ACTIVE,
          shoppingCartRefCode,
          locationUser: '',
          discount: discountInput,
          ...header,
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
        creatingHeader = true
        const result = await deps.orders.create(value, tx)
        if (!result?.success || !result.data) {
          const message = result?.message ?? 'Failed to create order status type'
          throw new SaleAbort({ success: false, message, data: result?.data ?? null, errors: [] }, isUniqueViolation(message))
        }
        // The persisted entity must echo the exact header.
        assertSaleHeader(header, result.data)
        assertDiscountHeader(discountInput, result.data)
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

        return result as ServiceResult<PersistedSale> & { data: PersistedSale }
      })

      // Only reached after commit.
      await deps.publishSale({ id: String(created.data.id ?? ''), idStore, pCodeRef: String(created.data.pCodeRef ?? '') })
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
      const { pId, requested, available, reserved = 0, onHand } = error.payload
      LogWarning(`registerSalesStore: stock insuficiente pId=${pId} pedido=${requested} disponible=${available} comprometido=${reserved}`)
      const message = shortfallMessage({ available, reserved, name: 'este producto' })

      // The cart is kept by the POS: the structured context lets it point at the line and fix the quantity.
      return saleFailure(message, [{
        message, path: ['input', 'pId'], type: 'stock.insufficient',
        context: { key: 'pId', label: 'pId', value: requested, limit: available, pId, reserved, onHand: onHand ?? null }
      }])
    }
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
    // An accounting rule rejected the sale inside the transaction: nothing was persisted,
    // so this is a definitive rejection and the POS may retry once the cause is fixed.
    if (error instanceof AccountingError) {
      LogDanger(`registerSalesStore: rechazada por contabilidad (${error.code})`)

      return saleFailure(`La venta no se registró: ${error.message}`, [{ message: error.message, path: ['paymentInput'], type: error.code }])
    }
    if (deps.financialEnabled) {
      // Unexpected infrastructure or commit errors are ambiguous to the POS.
      // This wording is recognized by classifySaleResponse in pkg-hook.
      const kind = error instanceof Error ? error.name : typeof error
      const code = (error as { code?: unknown } | null)?.code
      LogDanger(`registerSalesStore: resultado financiero no verificado [${kind}${code ? ` ${String(code)}` : ''}]`)

      return saleFailure('Verifica el pago original: no fue posible confirmar el resultado')
    }
    LogDanger(`Error in registerSalesStore: ${errorMessage(error)}`)

    return saleFailure(errorMessage(error))
  }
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
