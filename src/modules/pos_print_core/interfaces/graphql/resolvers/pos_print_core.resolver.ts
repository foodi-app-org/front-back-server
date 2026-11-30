import { ClientServicesTenantFactory } from '@modules/clients/main/factories/roles-services.factory'
import { computeCartTotals } from 'exact-cart-totals'
import { EscposNetworkPrinterAdapter } from '@modules/pos_print_core/infrastructure/adapters/escpos-usb-printer.adapter'
import { ShoppingCartServicesTenantFactory } from '@modules/shopping/main/factories/shopping.factories'
import { StatusOrderServicesTenantFactory } from '@modules/status_order/infrastructure/services'
import { StoreServicesTenantFactory } from '@modules/store/main/factories/store-services.factory'
import { loadLogoBase64, loadReceiptSettings } from '@modules/pos_print_core/infrastructure/receipt-settings.reader'
import { receiptLineWidth } from '@modules/pos_print_core/domain/receipt-settings'
import { GraphQLContext } from '@shared/types/context'
import { convertTimezone } from '@shared/utils/convert-time-zone'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import { WhatsappSessionsService } from '@modules/whatsapp_sessions/application/whatsapp-sessions.service'
import { getWhatsappGateway } from '@modules/whatsapp_sessions/infrastructure/gateway'
import { WhatsappSessionScope } from '@modules/whatsapp_sessions/infrastructure/db/sequelize/models/sequelize-whatsapp-session.model'
import {
  createHourlyLimiter,
  SendSaleReceiptWhatsappUseCase,
  type ReceiptSenderScope
} from '@modules/pos_print_core/application/use-cases/send-sale-receipt-whatsapp.usecase'
import type { WhatsappReceiptData } from '@modules/pos_print_core/domain/services/whatsapp-receipt.service'

const printer = new EscposNetworkPrinterAdapter()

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
    discount
  } = data as { id?: string | null, createdAt?: Date | null, shoppingCartRefCode?: string | null, discount?: unknown }

  const shoppingServices = ShoppingCartServicesTenantFactory(idStore)
  const shopping = await shoppingServices.getAllByRefCode.execute(String(shoppingCartRefCode ?? ''), saleId)
  const servicesStore = StoreServicesTenantFactory(idStore)
  const servicesClient = ClientServicesTenantFactory(idStore)
  const store = await servicesStore.findById.execute(idStore)
  const client = await servicesClient.findById.execute(String(clientId || idStore))

  const safeShopping = sanitizeShoppingNumbers(shopping as any[])

  const totals = computeCartTotals(safeShopping, {
    currencySymbol: '$',
    includeExtras: true,
    globalDiscountPercent: toSafeNumber(discount, 0),
  })

  return { createdAt: createdAt ?? null, store, client, safeShopping, totals }
}

/** Factura de WhatsApp a partir de la misma venta que imprime el ticket. */
const loadWhatsappReceipt = async (idStore: string, saleId: string): Promise<WhatsappReceiptData | null> => {
  let snapshot: Awaited<ReturnType<typeof loadSaleSnapshot>>
  try {
    snapshot = await loadSaleSnapshot(idStore, saleId)
  } catch {
    return null
  }
  const { createdAt, store, client, safeShopping, totals } = snapshot
  const settings = await loadReceiptSettings(idStore)
  const clientData = (client as { data?: { clientName?: string | null, clientLastName?: string | null } } | null)?.data
  const clientName = [clientData?.clientName, clientData?.clientLastName].filter(Boolean).join(' ').trim()
  const lines = (Array.isArray(safeShopping) ? safeShopping : []).map((shop: any) => {
    const quantity = toSafeNumber(shop?.cantProducts, 1)
    const product = shop?.products ?? {}
    return {
      name: String(product?.pName ?? 'Producto'),
      quantity,
      total: toSafeNumber(product?.ProPrice, 0) * quantity,
      comment: typeof shop?.comments === 'string' ? shop.comments : null,
      extras: (Array.isArray(product?.dataExtra) ? product.dataExtra : []).map((extra: any) => ({
        name: String(extra?.extraName ?? 'Extra'),
        quantity: toSafeNumber(extra?.quantity, 1),
        total: toSafeNumber(extra?.quantity, 1) * toSafeNumber(extra?.extraPrice, 0)
      }))
    }
  })
  const t = totals as unknown as Record<string, number>
  return {
    storeName: String((store as { storeName?: string } | null)?.storeName ?? ''),
    code: saleId,
    date: createdAt,
    clientName: clientName || null,
    lines,
    totals: {
      subtotal: t.subtotal ?? 0,
      totalExtras: t.totalExtras ?? 0,
      totalVat: t.totalVat ?? 0,
      totalDiscounts: t.totalDiscounts ?? 0,
      globalDiscountValue: t.globalDiscountValue ?? 0,
      total: t.grandTotalAfterGlobalDiscount ?? t.grandTotal ?? 0
    },
    header: settings.header,
    footer: settings.footer
  }
}

const RECEIPTS_PER_HOUR = Number(process.env.RECEIPT_WHATSAPP_PER_HOUR ?? 60)
const allowReceipt = createHourlyLimiter(Number.isFinite(RECEIPTS_PER_HOUR) && RECEIPTS_PER_HOUR > 0 ? RECEIPTS_PER_HOUR : 60)

export const printResolvers = {
  Mutation: {
    printSaleTicket: async (_: any, { saleId }: { saleId: string }, context: GraphQLContext) => {
      try { 
        const idStore = context.restaurant ?? ''
        const { createdAt, store, client, safeShopping, totals } = await loadSaleSnapshot(idStore, saleId)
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
          date: convertTimezone(createdAt as Date),
          store,
          client: client?.data,
          products: safeShopping,
          totals,
          info: {
            pCodeRef
          }
        }
        // Owner receipt settings (paper, header, footer, logo, copies).
        const settings = await loadReceiptSettings(idStore)
        const logoBase64 = settings.showLogo ? await loadLogoBase64((store as any)?.Image) : null
        const successPrinted = await printer.print(sale, {
          width: receiptLineWidth(settings.paperSize),
          header: settings.header,
          footer: settings.footer,
          logoBase64,
          copies: settings.copies
        })
        if (!successPrinted) {
          return {
            success: false,
            message: 'Error al imprimir el ticket',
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
        return { success: false, message: (err as Error).message }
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
