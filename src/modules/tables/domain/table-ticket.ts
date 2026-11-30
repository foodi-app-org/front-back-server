import type { TableSession, TableSessionItem } from './table-session'
import { failSession, sessionTotals } from './table-session'

/** Minor units → decimal number for the receipt printer (it formats money itself). */
const amount = (minor: bigint | string): number => Number(BigInt(minor)) / 100

export type TableTicketKind = 'PRE_BILL' | 'KITCHEN_ORDER'

/**
 * Builds the document the existing receipt printer understands (same layout as a
 * sale ticket) for an OPEN tab:
 * - PRE_BILL: every active item with totals ("precuenta", not an invoice).
 * - KITCHEN_ORDER: one order (comanda) without prices' totals section.
 */
export function tableTicket (input: {
  kind: TableTicketKind
  tableName: string
  section: string | null
  session: TableSession
  items: readonly TableSessionItem[]
  orderNumber?: number | null
  waiter?: string | null
}) {
  const active = input.items.filter(item => item.status === 'ACTIVE' &&
    (input.kind === 'PRE_BILL' || item.orderNumber === input.orderNumber))
  if (active.length === 0) {
    failSession('TABLE_SESSION_EMPTY', input.kind === 'PRE_BILL' ? 'La cuenta no tiene productos' : 'El pedido no existe o no tiene productos')
  }
  const products = active.map(item => ({
    cantProducts: item.quantity,
    comments: item.comment ?? '',
    products: {
      pName: item.productName,
      ProPrice: amount(item.unitPriceMinor),
      dataExtra: item.extras.map(extra => ({ extraName: extra.name, extraPrice: amount(extra.unitPriceMinor), quantity: extra.quantity })),
      dataOptional: Array.isArray(item.optionals) ? item.optionals : []
    }
  }))
  const where = `${input.tableName}${input.section ? ` · ${input.section}` : ''}`
  const lines = [
    `Mesa: ${where}`,
    ...(input.session.guests ? [`Comensales: ${input.session.guests}`] : []),
    ...(input.waiter ? [`Atiende: ${input.waiter}`] : [])
  ]

  if (input.kind === 'KITCHEN_ORDER') {
    return {
      products,
      totals: null,
      info: { title: 'COMANDA', referenceLabel: 'Pedido N°', pCodeRef: String(input.orderNumber), lines }
    }
  }

  const totals = sessionTotals(input.session, active)
  const extras = active.reduce((sum, item) =>
    sum + item.extras.reduce((acc, extra) => acc + BigInt(extra.unitPriceMinor) * BigInt(extra.quantity), BigInt(0)), BigInt(0))

  return {
    products,
    totals: {
      subtotal: amount(totals.consumedMinor - extras),
      totalExtras: amount(extras),
      grandTotalAfterGlobalDiscount: amount(totals.consumedMinor),
      paymentMethod: 'Pendiente de pago'
    },
    info: {
      title: 'PRECUENTA',
      referenceLabel: 'Cuenta',
      pCodeRef: input.session.sessionId.slice(0, 8).toUpperCase(),
      lines: [...lines, 'Documento no válido como factura']
    }
  }
}
