/**
 * Factura de venta como mensaje de WhatsApp (texto plano con el formato de
 * WhatsApp: *negrita*, _cursiva_). Función pura: no consulta nada.
 */

import { NON_FISCAL_RECEIPT_LEGEND } from '../receipt-settings'

export interface WhatsappReceiptExtra {
  name: string
  quantity: number
  total: number
}

export interface WhatsappReceiptLine {
  name: string
  quantity: number
  /** Total de la línea (precio × cantidad), sin extras. */
  total: number
  extras?: WhatsappReceiptExtra[]
  comment?: string | null
}

export interface WhatsappReceiptTotals {
  subtotal: number
  totalExtras?: number
  totalVat?: number
  /** Impuesto excluido rotulado por familia (receipt-totals.taxAddedRows). */
  taxAddedRows?: Array<{ label: string, amount: number }>
  totalDiscounts?: number
  globalDiscountValue?: number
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
}

export interface WhatsappReceiptData {
  storeName: string
  code: string
  date?: Date | string | null
  clientName?: string | null
  lines: WhatsappReceiptLine[]
  totals: WhatsappReceiptTotals
  /** Encabezado y pie configurados por el dueño para el ticket. */
  header?: string | null
  footer?: string | null
}

const money = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 })

export const formatReceiptMoney = (value: unknown): string => {
  const amount = Number(value)
  return money.format(Number.isFinite(amount) ? amount : 0).replace(/ /g, ' ')
}

const formatDate = (value?: Date | string | null): string | null => {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Bogota' })
    .format(date)
    .replace(/ /g, ' ')
}

const clean = (value?: string | null): string => String(value ?? '').replace(/[*_~`]/g, '').trim()

/** Límite práctico para un solo mensaje de WhatsApp. */
export const WHATSAPP_RECEIPT_MAX_LENGTH = 3500

export const buildWhatsappReceiptText = (data: WhatsappReceiptData): string => {
  const lines: string[] = []
  const header = clean(data.header)
  lines.push(`🧾 *${clean(data.storeName) || 'Tu comercio'}*`)
  if (header) lines.push(header)
  lines.push('')
  lines.push(`*Comprobante de venta #${clean(data.code)}*`)
  lines.push(`_${NON_FISCAL_RECEIPT_LEGEND}_`)
  const date = formatDate(data.date)
  if (date) lines.push(`Fecha: ${date}`)
  const client = clean(data.clientName)
  if (client) lines.push(`Cliente: ${client}`)
  lines.push('')

  for (const item of data.lines) {
    lines.push(`• ${item.quantity} × ${clean(item.name)} — ${formatReceiptMoney(item.total)}`)
    for (const extra of item.extras ?? []) {
      lines.push(`   + ${extra.quantity} × ${clean(extra.name)} — ${formatReceiptMoney(extra.total)}`)
    }
    const comment = clean(item.comment)
    if (comment) lines.push(`   _Nota: ${comment}_`)
  }

  const { totals } = data
  lines.push('')
  lines.push(`Subtotal: ${formatReceiptMoney(totals.subtotal)}`)
  if (Number(totals.totalExtras) > 0) lines.push(`Extras: ${formatReceiptMoney(totals.totalExtras)}`)
  if (Number(totals.totalDiscounts) > 0) lines.push(`Descuentos: -${formatReceiptMoney(totals.totalDiscounts)}`)
  if (Number(totals.globalDiscountValue) > 0) lines.push(`Descuento global: -${formatReceiptMoney(totals.globalDiscountValue)}`)
  if (totals.taxAddedRows?.length) for (const row of totals.taxAddedRows) lines.push(`${row.label} ${formatReceiptMoney(row.amount)}`)
  else if (Number(totals.totalVat) > 0) lines.push(`Impuestos: ${formatReceiptMoney(totals.totalVat)}`)
  if (Number(totals.delivery) > 0) lines.push(`Domicilio: ${formatReceiptMoney(totals.delivery)}`)
  else if (totals.deliveryCourtesy) lines.push('Domicilio: Cortesía del comercio')
  if (Number(totals.tip) > 0) lines.push(`Propina: ${formatReceiptMoney(totals.tip)}`)
  lines.push(`*Total: ${formatReceiptMoney(totals.total)}*`)
  if (Number(totals.externalDelivery) > 0) {
    lines.push(`Domicilio externo (pago directo al proveedor): ${formatReceiptMoney(totals.externalDelivery)}`)
    if (totals.customerTotal != null) lines.push(`Costo total para el cliente: ${formatReceiptMoney(totals.customerTotal)}`)
  }
  if (totals.taxLines && totals.taxLines.length > 0) {
    lines.push('')
    lines.push('_Impuestos_')
    for (const tax of totals.taxLines) {
      lines.push(`${clean(tax.label)} Base ${formatReceiptMoney(tax.base)} Imp ${formatReceiptMoney(tax.tax)}`)
    }
    if (totals.pricesIncludeTax) lines.push('_Precios con impuestos incluidos_')
  }

  const footer = clean(data.footer)
  lines.push('')
  lines.push(footer || '¡Gracias por tu compra!')

  const text = lines.join('\n')
  // Pedidos muy largos: se recorta el detalle y se conserva el total.
  if (text.length <= WHATSAPP_RECEIPT_MAX_LENGTH) return text
  const totalLine = `*Total: ${formatReceiptMoney(totals.total)}*`
  return `${text.slice(0, WHATSAPP_RECEIPT_MAX_LENGTH - totalLine.length - 30)}\n…\n${totalLine}`
}

/** Dígitos con indicativo; celulares colombianos de 10 dígitos reciben el 57. null si no es válido. */
export const normalizeWhatsappPhone = (value: unknown): string | null => {
  let digits = String(value ?? '').replace(/\D/g, '')
  if (digits.length === 10 && digits.startsWith('3')) digits = `57${digits}`
  if (digits.length < 8 || digits.length > 15) return null
  return digits
}
