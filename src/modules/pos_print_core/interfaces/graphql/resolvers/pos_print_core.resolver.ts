import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { ClientServicesTenantFactory } from '@modules/clients/main/factories/roles-services.factory'
import { readSaleDeliveryTerms } from '@modules/delivery/application/read-sale-delivery-terms'
import { saleReceiptDocument } from '@modules/electronic_invoicing/main/sale-receipt-document'
import { listPaymentEvidence } from '@modules/payments/application/use-cases/register-sale-payment'
import { computeSaleReceiptTotals, type ReceiptSaleHeader } from '@modules/pos_print_core/application/sale-receipt-totals'
import {
  createHourlyLimiter,
  type ReceiptSenderScope,
  SendSaleReceiptWhatsappUseCase
} from '@modules/pos_print_core/application/use-cases/send-sale-receipt-whatsapp.usecase'
import { PRINT_FAILURE_MESSAGES, type PrintFailure } from '@modules/pos_print_core/domain/print-failure'
import { receiptCourtesySavings, resolveReceiptLine } from '@modules/pos_print_core/domain/services/receipt-lines'
import type { WhatsappReceiptData, WhatsappReceiptSettlement } from '@modules/pos_print_core/domain/services/whatsapp-receipt.service'
import { EscposNetworkPrinterAdapter } from '@modules/pos_print_core/infrastructure/adapters/escpos-usb-printer.adapter'
import type { ReceiptPayment } from '@modules/pos_print_core/infrastructure/adapters/helpers/receipt-printer'
import { storeReceiptLayout } from '@modules/pos_print_core/infrastructure/adapters/helpers/store-receipt-layout'
import { loadReceiptSettings } from '@modules/pos_print_core/infrastructure/receipt-settings.reader'
import { settleSale } from '@modules/sales/domain/sale-settlement'
import { SalesServicesFactory } from '@modules/sales/infrastructure/services'
import { saleVersionLinks } from '@modules/sales_corrections/infrastructure/queries/sale-version-links'
import { ShoppingCartServicesTenantFactory } from '@modules/shopping/main/factories/shopping.factories'
import { readSaleTaxSummary } from '@modules/status_order/infrastructure/queries/sale-tax-summary'
import { StatusOrderServicesTenantFactory } from '@modules/status_order/infrastructure/services'
import { StoreServicesTenantFactory } from '@modules/store/main/factories/store-services.factory'
import { hasTaxSnapshot } from '@modules/taxes/domain/sale-tax-snapshot'
import { WhatsappSessionsService } from '@modules/whatsapp_sessions/application/whatsapp-sessions.service'
import { WhatsappSessionScope } from '@modules/whatsapp_sessions/infrastructure/db/sequelize/models/sequelize-whatsapp-session.model'
import { getWhatsappGateway } from '@modules/whatsapp_sessions/infrastructure/gateway'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import { GraphQLContext } from '@shared/types/context'
import { LogWarning } from '@shared/utils/logger.utils'
import { toFiniteNumber } from '@shared/utils/money-format'

const printer = new EscposNetworkPrinterAdapter()
/** The receipt is still useful without its electronic document: a read failure never blocks it. */
const loadFiscalDocument = async (idStore: string, saleRef: string) => {
  try { return await saleReceiptDocument(idStore, saleRef) } catch (error) {
    LogWarning(`Receipt fiscal document unavailable for ${saleRef}: ${(error as Error).message}`)

    return null
  }
}
/**
 * Coerces a value into a finite number for totals computation.
 * Returns the provided fallback when the value is an object, null,
 * empty or otherwise not parseable (e.g. a corrupted '[object Object]').
 */
const toSafeNumber = (value: unknown, fallback: number): number => {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : fallback
  }
  if (typeof value === 'string') {
    const parsed = Number(value.replace(/[, ]+/g, ''))

    return Number.isFinite(parsed) ? parsed : fallback
  }

  return fallback
}
/**
 * Normalizes the numeric fields consumed by computeCartTotals
 * (extraPrice, quantity on extras; discount on the product) so that
 * corrupted or non-numeric values do not break ticket printing.
 */
const sanitizeShoppingNumbers = (carts: any[]): any[] => {
  if (!Array.isArray(carts)) {
    return carts
  }

  return carts.map((cart) => {
    const products = cart?.products

    if (!products || typeof products !== 'object') {
      return cart
    }
    const sanitizeExtras = (extras: unknown): unknown => {
      if (!Array.isArray(extras)) {
        return extras
      }

      return extras.map((extra) => {
        if (!extra || typeof extra !== 'object') {
          return extra
        }

        return {
          ...extra,
          extraPrice: toSafeNumber((extra as any).extraPrice, 0),
          quantity: toSafeNumber((extra as any).quantity, 1)
        }
      })
    }

    return {
      ...cart,
      products: {
        ...products,
        discount: toSafeNumber(products.discount, 0),
        dataExtra: sanitizeExtras(products.dataExtra),
        dataOptional: sanitizeExtras(products.dataOptional)
      }
    }
  })
}
/**
 * Datos de una venta del comercio (carrito, tienda, cliente y totales exactos).
 * Compartido por la impresión del ticket y el envío de la factura por WhatsApp.
 * Lanza Error si la venta no existe.
 */
const loadSaleSnapshot = async (idStore: string, saleId: string) => {
  const services = StatusOrderServicesTenantFactory(idStore)
  const response = await services.getOneByCodeRef.execute(saleId)
  const {
    success,
    message,
    data
  } = response ?? {
    success: false,
    message: 'Error al obtener la venta',
    data: null
  }

  if (success === false || !data) {
    throw new Error(message || 'Error al obtener la venta')
  }
  const {
    id: clientId,
    createdAt,
    shoppingCartRefCode,
    stPId
  } = data as { id?: string | null, createdAt?: Date | null, shoppingCartRefCode?: string | null, stPId?: string | null }
  const shoppingServices = ShoppingCartServicesTenantFactory(idStore)
  const shopping = await shoppingServices.getAllByRefCode.execute(String(shoppingCartRefCode ?? ''), saleId)
  const servicesStore = StoreServicesTenantFactory(idStore)
  const servicesClient = ClientServicesTenantFactory(idStore)
  const store = await servicesStore.findById.execute(idStore)
  const client = await servicesClient.findById.execute(String(clientId || idStore))
  const safeShopping = sanitizeShoppingNumbers(shopping as any[])
  // TAX-2.6: what was charged (persisted header + tax snapshot), never the legacy recomputation
  // that added ProductSold.vat on top and read `discount` as a percentage.
  const deliveryTerms = await readSaleDeliveryTerms(idStore, saleId, stPId)
  const header = { ...(data as ReceiptSaleHeader), ...deliveryTerms }
  const taxSummary = hasTaxSnapshot(header) && stPId ? await readSaleTaxSummary(idStore, String(stPId)) : null
  const totals = computeSaleReceiptTotals(header, (shopping ?? []) as unknown as Array<Record<string, unknown>>, taxSummary)

  if (!totals.valid) LogWarning(`Receipt financial reconciliation: ${totals.issues.join(', ')}`)

  return { createdAt: createdAt ?? null, store, client, safeShopping, totals, change: header.change ?? null }
}
const fromMinor = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)

  return Number.isFinite(n) ? n / 100 : null
}
/**
 * Confirmed collections of the sale (sale_payments) for the ticket: method, amount, cash tendered,
 * change and authorization reference. Legacy sales without rows print only the header change.
 */
const loadReceiptPayments = async (idStore: string, saleRef: string): Promise<ReceiptPayment[]> => {
  try {
    const rows = await new SequelizeCashRepository(idStore).read(tx => listPaymentEvidence(tx, idStore, saleRef))

    return rows
      .filter(p => p.direction === 'COLLECTION' && p.status === 'CONFIRMED')
      .map(p => ({
        method: String(p.methodNameSnapshot ?? 'Pago'),
        amount: fromMinor(p.amountAppliedMinor) ?? 0,
        tendered: fromMinor(p.cashTenderedMinor),
        change: fromMinor(p.cashChangeMinor),
        reference: p.externalReference ?? null
      }))
  } catch (error) {
    LogWarning(`Receipt payments unavailable for ${saleRef}: ${(error as Error).message}`)

    return []
  }
}
const minorToAmount = (value: bigint): number => Number(value) / 100
/**
 * Estado financiero de la venta con la misma derivación que el detalle de la
 * orden (sale_refunds + estado del pedido). Si no se puede leer, el comprobante
 * no se envía: nunca se manda una venta devuelta como si estuviera vigente.
 */
const loadReceiptSettlement = async (idStore: string, saleRef: string): Promise<WhatsappReceiptSettlement | null> => {
  const [facts] = await SalesServicesFactory(idStore).facts.byReferences([saleRef])

  if (!facts) return null
  const settlement = settleSale(facts)

  return {
    state: settlement.state,
    refundPending: settlement.refundPending,
    original: minorToAmount(settlement.originalMinor),
    refunded: minorToAmount(settlement.confirmedRefundMinor),
    pendingRefund: minorToAmount(settlement.pendingRefundMinor),
    net: minorToAmount(settlement.netMinor),
    lastRefundAt: settlement.lastRefundAt
  }
}
/**
 * Comprobante de WhatsApp con los mismos datos e importes que el ticket impreso:
 * líneas liquidadas por exact-cart-totals (precio vendido, no el del catálogo),
 * opciones, extras, descuentos, impuestos, pagos y cambio. Se lee de la base en
 * cada envío.
 */
const loadWhatsappReceipt = async (idStore: string, saleId: string): Promise<WhatsappReceiptData | null> => {
  let snapshot: Awaited<ReturnType<typeof loadSaleSnapshot>>

  try {
    snapshot = await loadSaleSnapshot(idStore, saleId)
  } catch {
    return null
  }
  const { createdAt, store, client, safeShopping, totals, change } = snapshot
  const [settings, payments, settlement, fiscal, versions] = await Promise.all([
    loadReceiptSettings(idStore),
    loadReceiptPayments(idStore, saleId),
    loadReceiptSettlement(idStore, saleId),
    loadFiscalDocument(idStore, saleId),
    saleVersionLinks(idStore, saleId)
  ])
  const details = totals.lines
  const storeData = (store ?? {}) as Record<string, string | null | undefined>
  const clientData = ((client as { data?: Record<string, string | null | undefined> } | null)?.data ?? {})
  const clientName = [clientData.clientName, clientData.clientLastName].filter(Boolean).join(' ').trim()
  const lines = (Array.isArray(safeShopping) ? safeShopping : []).map((shop: unknown, index: number) => resolveReceiptLine(shop, details[index]))

  return {
    storeName: String(storeData.storeName ?? ''),
    store: {
      nit: storeData.NitStore ?? null,
      description: storeData.description ?? null,
      address: storeData.addressStore ?? null,
      phone: storeData.storePhone ?? null,
      email: storeData.emailStore ?? null,
      website: storeData.siteWeb ?? null
    },
    code: saleId,
    replacedBy: versions.replacedBy,
    date: createdAt,
    clientName: clientName || null,
    client: {
      name: clientName || null,
      document: clientData.ccClient ?? null,
      phone: clientData.clientNumber ?? null,
      email: clientData.email ?? null,
      address: clientData.clientAddress ?? null
    },
    lines,
    totals: {
      subtotal: totals.subtotal,
      totalExtras: totals.totalExtras,
      totalVat: totals.totalVat,
      taxAddedRows: totals.taxAddedRows,
      totalDiscounts: totals.totalDiscounts,
      globalDiscountValue: totals.globalDiscountValue,
      globalDiscountPercent: totals.globalDiscountPercent,
      merchandiseNet: totals.merchandiseNet,
      delivery: totals.delivery,
      tip: totals.tip,
      externalDelivery: totals.externalDelivery,
      customerTotal: totals.customerTotal,
      deliveryCourtesy: totals.deliveryCourtesy,
      taxLines: totals.taxLines,
      pricesIncludeTax: totals.pricesIncludeTax,
      total: totals.grandTotalAfterGlobalDiscount,
      payments,
      courtesy: receiptCourtesySavings(details),
      change: change === null || change === undefined || change === '' ? null : toFiniteNumber(change, 0)
    },
    settlement,
    fiscal,
    header: settings.header,
    footer: settings.footer,
    currency: settings.currency,
    numberLocale: settings.numberFormat,
    timezone: settings.timezone,
    showClient: settings.showClient,
    showUnitPrice: settings.showUnitPrice
  }
}
const RECEIPTS_PER_HOUR = Number(process.env.RECEIPT_WHATSAPP_PER_HOUR ?? 60)
const allowReceipt = createHourlyLimiter(Number.isFinite(RECEIPTS_PER_HOUR) && RECEIPTS_PER_HOUR > 0 ? RECEIPTS_PER_HOUR : 60)

export const printResolvers = {
  Mutation: {
    printSaleTicket: async (_: any, { saleId }: { saleId: string }, context: GraphQLContext) => {
      try {
        const idStore = context.restaurant ?? ''
        const { createdAt, store, client, safeShopping, totals, change } = await loadSaleSnapshot(idStore, saleId)
        const pCodeRef = saleId

        try {
          const { mkdir, writeFile } = await import('fs/promises')
          const { join } = await import('path')
          const outDir = join(process.cwd(), 'tmp', 'pos_print_core')

          await mkdir(outDir, { recursive: true })
          const filePath = join(outDir, `sale-totals-${pCodeRef}.json`)

          await writeFile(filePath, JSON.stringify(safeShopping, null, 2), 'utf8')
        } catch {
          // ignore file save errors
        }
        const sale = {
          date: createdAt == null ? null : new Date(createdAt),
          store,
          client: client?.data,
          products: safeShopping,
          totals: { ...totals, payments: await loadReceiptPayments(idStore, saleId), change },
          info: {
            pCodeRef
          },
          fiscal: await loadFiscalDocument(idStore, saleId)
        }
        // Owner receipt settings (paper, header, footer, logo, copies).
        const settings = await loadReceiptSettings(idStore)
        let failure: PrintFailure = 'UNKNOWN'
        const successPrinted = await printer.print(sale, {
          ...await storeReceiptLayout(idStore, settings),
          role: 'receipt',
          onFailure: reason => { failure = reason }
        })

        if (!successPrinted) {
          return {
            success: false,
            message: PRINT_FAILURE_MESSAGES[failure],
            data: null
          }
        }

        return {
          success: true,
          message: settings.copies > 1
            ? `Ticket enviado a imprimir (${settings.copies} copias)`
            : 'Ticket enviado a imprimir correctamente',
          data: null
        }
      } catch (err) {
        // The cause may carry SQL or paths: only the log has it.
        console.error('printSaleTicket:', err)

        return { success: false, message: 'No se pudo preparar el comprobante, así que no se envió a la impresora. Inténtalo de nuevo.' }
      }
    },
    sendSaleReceiptWhatsapp: async (
      _: unknown,
      { saleId, phone, sender }: { saleId: string, phone: string, sender: ReceiptSenderScope },
      context: GraphQLContext
    ) => {
      // La capa de políticas ya validó orders:read; el remitente se re-verifica al enviar.
      const access = context.access ?? requirePermission(context, 'orders', 'read')
      const gateway = getWhatsappGateway()
      const sessions = new WhatsappSessionsService(access, gateway)
      const useCase = new SendSaleReceiptWhatsappUseCase({
        loadSale: code => loadWhatsappReceipt(access.idStore, code),
        resolveSender: async scope => {
          const resolved = await sessions.resolveSender(scope === 'STORE' ? WhatsappSessionScope.STORE : WhatsappSessionScope.USER)

          return { remoteSessionId: resolved.row?.remoteSessionId ?? null, ready: resolved.ready }
        },
        gateway,
        allow: () => allowReceipt(access.idStore)
      })

      return useCase.execute({ saleCode: saleId, phone, sender })
    }
  }
}
