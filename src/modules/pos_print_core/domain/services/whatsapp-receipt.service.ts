/**
 * Factura de venta como mensaje de WhatsApp (texto plano con el formato de
 * WhatsApp: *negrita*, _cursiva_). Función pura: no consulta nada.
 */

import type { ReceiptFiscalDocument } from '@modules/electronic_invoicing/application/receipt-document'
import {
 formatDecimalQuantity, formatMoneyAmount, type MoneyFormat,toFiniteNumber
} from '@shared/utils/money-format'

import { nonFiscalLegend } from '../receipt-settings'
import type { ResolvedReceiptLine } from './receipt-lines'

/** Línea del comprobante: la misma lectura que imprime el ticket (resolveReceiptLine). */
export type WhatsappReceiptLine = ResolvedReceiptLine

export interface WhatsappReceiptPayment {
  method: string
  amount: number
  tendered?: number | null
  change?: number | null
  reference?: string | null
}

export interface WhatsappReceiptTotals {
  subtotal: number
  totalExtras?: number
  totalVat?: number
  /** Impuesto excluido rotulado por familia (receipt-totals.taxAddedRows). */
  taxAddedRows?: Array<{ label: string, amount: number }>
  totalDiscounts?: number
  globalDiscountValue?: number
  globalDiscountPercent?: number
  /** Bruto menos descuentos de la venta, exacto; null si no es representable. */
  merchandiseNet?: number | null
  delivery?: number
  tip?: number
  /** Domicilio que el cliente paga directo al proveedor: informativo, fuera del total cobrado. */
  externalDelivery?: number
  deliveryCourtesy?: boolean
  customerTotal?: number | null
  /** TAX-2.6: desglose persistido por tarifa (sale_tax_lines). */
  taxLines?: Array<{ label: string, base: number, tax: number }>
  pricesIncludeTax?: boolean
  /** Total cobrado persistido (nunca recalculado con el vat legacy). */
  total: number
  /** Cobros confirmados (sale_payments). Sin filas: ventas antiguas, solo `change`. */
  payments?: WhatsappReceiptPayment[]
  change?: number | null
  /** Valor de las cortesías (receiptCourtesySavings); sin él se suma el de las líneas. */
  courtesy?: number
}

/** Estado financiero derivado de la venta (sales/domain/sale-settlement), en unidades de la moneda. */
export interface WhatsappReceiptSettlement {
  state: 'UNPAID' | 'CANCELLED' | 'PAID' | 'PARTIALLY_REFUNDED' | 'FULLY_REFUNDED'
  refundPending: boolean
  /** Mercancía reconocida (después de descuentos; sin propina ni domicilio). */
  original: number
  refunded: number
  pendingRefund: number
  /** original − refunded. */
  net: number
  lastRefundAt?: string | null
}

/**
 * Rótulo del estado financiero, con las mismas palabras que el detalle de la
 * orden (front `orders/helpers/settlement.ts`). null cuando no hay nada que avisar.
 */
export const settlementNotice = (settlement?: Pick<WhatsappReceiptSettlement, 'state' | 'refundPending'> | null): { label: string, description: string } | null => {
  switch (settlement?.state) {
    case 'FULLY_REFUNDED':
      return { label: 'DEVUELTA TOTALMENTE', description: 'Todo el importe de la mercancía fue reembolsado. La venta original se conserva en el historial.' }
    case 'PARTIALLY_REFUNDED':
      return { label: 'DEVUELTA PARCIALMENTE', description: 'Parte del importe fue reembolsado; la venta sigue vigente por el resto.' + (settlement.refundPending ? ' Además hay un reembolso pendiente de confirmar.' : '') }
    case 'CANCELLED':
      return { label: 'CANCELADA', description: 'Pedido rechazado o cancelado. No cuenta como venta.' }
    default:
      return settlement?.refundPending ? { label: 'REEMBOLSO PENDIENTE', description: 'Hay un reembolso solicitado que aún no se confirma con el proveedor.' } : null
  }
}

export interface WhatsappReceiptStore {
  nit?: string | null
  description?: string | null
  address?: string | null
  phone?: string | null
  email?: string | null
  website?: string | null
}

export interface WhatsappReceiptClient {
  name?: string | null
  document?: string | null
  phone?: string | null
  email?: string | null
  address?: string | null
}

export interface WhatsappReceiptData {
  storeName: string
  store?: WhatsappReceiptStore | null
  code: string
  date?: Date | string | null
  /** Solo el nombre (ventas antiguas o sin datos completos del cliente). */
  clientName?: string | null
  client?: WhatsappReceiptClient | null
  lines: WhatsappReceiptLine[]
  totals: WhatsappReceiptTotals
  /** Estado financiero actual: devoluciones y cancelación se avisan en el comprobante. */
  settlement?: WhatsappReceiptSettlement | null
  /** Versión vigente si la venta se corrigió: la devolución total que la reemplaza no es una devolución al cliente. */
  replacedBy?: string | null
  /** Documento electrónico de la venta; sin él el comprobante es no fiscal. */
  fiscal?: ReceiptFiscalDocument | null
  /** Encabezado y pie configurados por el dueño para el ticket. */
  header?: string | null
  footer?: string | null
  /** Configuración › Regional: moneda, separadores y zona horaria del comercio. */
  currency?: string | null
  numberLocale?: string | null
  timezone?: string | null
  /** Mismas opciones que el ticket impreso. */
  showClient?: boolean
  showUnitPrice?: boolean
}

/** Monto exacto (con centavos cuando los tiene) en la moneda por defecto: COP. */
export const formatReceiptMoney = (value: unknown, format: MoneyFormat = {}): string =>
  formatMoneyAmount(value, format)

const formatDate = (value?: Date | string | null, timeZone = 'America/Bogota'): string | null => {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)

  if (Number.isNaN(date.getTime())) return null
  const options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }
  let formatter: Intl.DateTimeFormat

  try {
    formatter = new Intl.DateTimeFormat('es-CO', { ...options, timeZone })
  } catch {
    formatter = new Intl.DateTimeFormat('es-CO', { ...options, timeZone: 'America/Bogota' })
  }

  return formatter.format(date).replace(/\u202f/g, ' ')
}
const clean = (value?: string | null): string => String(value ?? '').replace(/[*_~`]/g, '').replace(/[^\S\n]+/g, ' ').trim()

/** Límite de texto por mensaje del servicio de WhatsApp (4096) con margen para "(1/2)". */
export const WHATSAPP_RECEIPT_MAX_LENGTH = 4000

const positive = (value: unknown): boolean => toFiniteNumber(value) > 0

/**
 * Comprobante de venta como texto de WhatsApp con el mismo contenido y los
 * mismos importes que el ticket impreso: comercio, cliente, cada línea con
 * opciones, extras, notas, descuentos e impuestos, totales, pagos y cambio.
 */
export const buildWhatsappReceiptText = (data: WhatsappReceiptData): string => {
  const format: MoneyFormat = { currency: data.currency ?? undefined, numberLocale: data.numberLocale ?? undefined }
  const money = (value: unknown): string => formatMoneyAmount(value, format)
  const quantity = (value: unknown): string => formatDecimalQuantity(value, format.numberLocale)
  const lines: string[] = []
  const storeName = clean(data.storeName) || 'Tu comercio'

  lines.push(`🧾 *${storeName}*`)
  const store = data.store ?? {}

  if (clean(store.nit)) lines.push(`NIT ${clean(store.nit)}`)
  const description = clean(store.description)

  if (description && description.toUpperCase() !== storeName.toUpperCase()) lines.push(description)
  if (clean(store.address)) lines.push(clean(store.address))
  if (clean(store.phone)) lines.push(`Tel. ${clean(store.phone)}`)
  if (clean(store.email)) lines.push(clean(store.email))
  if (clean(store.website)) lines.push(clean(store.website))
  const header = clean(data.header)

  if (header) lines.push(header)
  lines.push('')
  lines.push(`*Comprobante de venta #${clean(data.code)}*`)
  const legend = nonFiscalLegend(data.fiscal)

  if (legend) lines.push(`_${legend}_`)
  const date = formatDate(data.date, data.timezone ?? undefined)

  if (date) lines.push(`Fecha: ${date}`)
  // El estado financiero va arriba: quien recibe el comprobante debe verlo antes que los importes.
  const notice = data.replacedBy ? { label: 'CORREGIDA', description: `Este comprobante ya no es el vigente. El vigente es el #${clean(data.replacedBy)}.` } : settlementNotice(data.settlement)

  if (notice) {
    lines.push(`*Estado: ${notice.label}*`)
    lines.push(`_${notice.description}_`)
  }

  if (data.showClient !== false) {
    const client = data.client ?? {}
    const name = clean(client.name) || clean(data.clientName)
    const details = [
      clean(client.document) && `Doc: ${clean(client.document)}`,
      clean(client.phone) && `Tel: ${clean(client.phone)}`,
      clean(client.email),
      clean(client.address) && `Dir: ${clean(client.address)}`
    ].filter(Boolean) as string[]

    if (name || details.length) {
      lines.push(name ? `Cliente: ${name}` : 'Cliente')
      for (const detail of details) lines.push(`   ${detail}`)
    }
  }
  lines.push('')

  for (const item of data.lines) {
    lines.push(`• ${quantity(item.quantity)} × ${clean(item.name)} — ${money(item.gross)}`)
    if (clean(item.sku)) lines.push(`   Ref. ${clean(item.sku)}`)
    if (data.showUnitPrice !== false && item.quantity !== 1 && item.unitPrice > 0 && !item.free) lines.push(`   ${money(item.unitPrice)} c/u`)
    if (item.free) lines.push(item.courtesyOriginal > 0 ? `   _Cortesía (antes ${money(item.courtesyOriginal)})_` : '   _Cortesía_')
    for (const option of item.options) {
      const choices = option.choices.map(clean).filter(Boolean)

      lines.push(`   ◦ ${clean(option.name) || 'Opción'}${choices.length ? `: ${choices.join(', ')}` : ''}`)
    }
    for (const extra of item.extras) {
      lines.push(`   + ${quantity(extra.quantity)} × ${clean(extra.name)} — ${extra.gross > 0 ? money(extra.gross) : 'Incluido'}`)
    }
    const note = clean(item.note)

    if (note) lines.push(`   _Nota: ${note}_`)
    if (item.discount > 0) lines.push(`   Descuento${item.discountPercent > 0 ? ` ${quantity(item.discountPercent)}%` : ''}: -${money(item.discount)}`)
    for (const tax of item.taxes) lines.push(`   + ${clean(tax.label)}: ${money(tax.amount)}`)
    if (item.netTotal !== null) lines.push(`   *Neto línea: ${money(item.netTotal)}*`)
  }
  const units = data.lines.reduce((sum, item) => sum + item.quantity, 0)

  lines.push(`Artículos: ${quantity(units)}`)

  const { totals } = data

  lines.push('')
  lines.push(`Subtotal: ${money(totals.subtotal)}`)
  if (positive(totals.totalExtras) && !data.lines.some(line => line.extras.length)) lines.push(`Extras: ${money(totals.totalExtras)}`)
  if (positive(totals.totalDiscounts)) lines.push(`Descuentos: -${money(totals.totalDiscounts)}`)
  if (positive(totals.globalDiscountValue)) {
    const percent = toFiniteNumber(totals.globalDiscountPercent)

    lines.push(`Descuento comercial${percent > 0 ? ` (${quantity(percent)}%)` : ''}: -${money(totals.globalDiscountValue)}`)
  }
  if (totals.merchandiseNet !== null && totals.merchandiseNet !== undefined && (positive(totals.globalDiscountValue) || positive(totals.totalDiscounts))) {
    lines.push(`Neto de mercancía: ${money(totals.merchandiseNet)}`)
  }
  if (totals.taxAddedRows?.length) for (const row of totals.taxAddedRows) lines.push(`${clean(row.label).replace(/:$/, '')}: ${money(row.amount)}`)
  else if (positive(totals.totalVat)) lines.push(`Impuestos: ${money(totals.totalVat)}`)
  if (positive(totals.delivery)) lines.push(`Domicilio: ${money(totals.delivery)}`)
  else if (totals.deliveryCourtesy) lines.push('Domicilio: Cortesía del comercio')
  if (positive(totals.tip)) lines.push(`Propina: ${money(totals.tip)}`)
  lines.push(`*Total: ${money(totals.total)}*`)
  if (positive(totals.externalDelivery)) {
    lines.push(`Domicilio externo (pago directo al proveedor): ${money(totals.externalDelivery)}`)
    if (totals.customerTotal != null) lines.push(`Costo total para el cliente: ${money(totals.customerTotal)}`)
  }

  const settlement = data.settlement

  if (notice && !data.replacedBy && settlement && settlement.state !== 'CANCELLED') {
    lines.push('')
    lines.push(`*Estado financiero: ${notice.label}*`)
    if (settlement.refunded > 0) {
      lines.push(`Mercancía vendida: ${money(settlement.original)}`)
      const refundDate = formatDate(settlement.lastRefundAt, data.timezone ?? undefined)

      lines.push(`Reembolsado: -${money(settlement.refunded)}${refundDate ? ` (${refundDate})` : ''}`)
      lines.push(`*Mercancía vigente: ${money(settlement.net)}*`)
    }
    if (settlement.refundPending && settlement.pendingRefund > 0) lines.push(`Reembolso pendiente de confirmar: ${money(settlement.pendingRefund)}`)
  }

  const payments = totals.payments ?? []

  if (payments.length) {
    lines.push('')
    lines.push(payments.length > 1 ? '*Pagos*' : '*Pago*')
    for (const payment of payments) {
      lines.push(`${clean(payment.method) || 'Pago'}: ${money(payment.amount)}`)
      if (positive(payment.tendered)) lines.push(`   Recibido: ${money(payment.tendered)}`)
      if (positive(payment.change)) lines.push(`   Cambio: ${money(payment.change)}`)
      if (clean(payment.reference)) lines.push(`   Ref: ${clean(payment.reference)}`)
    }
  } else if (positive(totals.change)) {
    lines.push(`Cambio: ${money(totals.change)}`)
  }

  const courtesy = totals.courtesy ?? data.lines.reduce((sum, line) => sum + line.courtesyOriginal, 0)
  const savings = toFiniteNumber(totals.globalDiscountValue) + toFiniteNumber(totals.totalDiscounts) + courtesy

  if (savings > 0) lines.push(`_¡Ahorraste ${money(savings)}!_`)

  if (totals.taxLines && totals.taxLines.length > 0) {
    lines.push('')
    lines.push('_Impuestos_')
    for (const tax of totals.taxLines) {
      lines.push(`${clean(tax.label)} Base ${money(tax.base)} Imp ${money(tax.tax)}`)
    }
    if (totals.pricesIncludeTax) lines.push('_Precios con impuestos incluidos_')
  }

  const fiscal = data.fiscal

  if (fiscal) {
    lines.push('')
    lines.push(`*${clean(fiscal.title)} ${clean(fiscal.number)}*`)
    lines.push(`_${clean(fiscal.notice)}_`)
    if (fiscal.adjustments.length) lines.push(`Ajustado por: ${fiscal.adjustments.map(clean).join(', ')}`)
    lines.push(`${fiscal.codeName}: ${fiscal.code}`)
    lines.push(`Verifícalo en la DIAN: ${fiscal.verificationUrl}`)
  }

  const footer = clean(data.footer)

  lines.push('')
  lines.push(footer || '¡Gracias por tu compra!')

  return lines.join('\n')
}

/**
 * Parte el comprobante en mensajes de hasta `max` caracteres, siempre entre
 * líneas, para que nunca se recorte información. Con varias partes, cada una
 * lleva "(n/total)".
 */
export const splitWhatsappReceipt = (text: string, max: number = WHATSAPP_RECEIPT_MAX_LENGTH): string[] => {
  if (text.length <= max) return [text]
  const budget = max - 12
  const parts: string[] = []
  let current = ''

  for (const line of text.split('\n')) {
    // Una línea más larga que el presupuesto (nota muy extensa) se corta en trozos.
    const pieces = line.length > budget ? line.match(new RegExp(`[\\s\\S]{1,${budget}}`, 'g')) ?? [line] : [line]

    for (const piece of pieces) {
      const next = current ? `${current}\n${piece}` : piece

      if (next.length > budget && current) {
        parts.push(current)
        current = piece
      } else {
        current = next
      }
    }
  }
  if (current) parts.push(current)

  return parts.map((part, index) => `${part}\n(${index + 1}/${parts.length})`)
}

/** Dígitos con indicativo; celulares colombianos de 10 dígitos reciben el 57. null si no es válido. */
export const normalizeWhatsappPhone = (value: unknown): string | null => {
  let digits = String(value ?? '').replace(/\D/g, '')

  if (digits.length === 10 && digits.startsWith('3')) digits = `57${digits}`
  if (digits.length < 8 || digits.length > 15) return null

  return digits
}
