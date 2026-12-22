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
  /** Kitchen order already printed before: the kitchen must not prepare it twice. */
  copy?: boolean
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
      info: {
        title: input.copy ? 'COPIA - COMANDA' : 'COMANDA',
        referenceLabel: 'Pedido N°',
        pCodeRef: String(input.orderNumber),
        lines: input.copy ? ['COPIA: este pedido ya se imprimió', ...lines] : lines
      }
    }
  }

  const totals = sessionTotals(input.session, active)

  return {
    products,
    totals: {
      // Σ lineTotalMinor already includes the extras, as the sale ticket's subtotal does: the printer has
      // no extras row, so splitting them out left 'Subtotal cobrable' ≠ TOTAL without explanation.
      subtotal: amount(totals.consumedMinor),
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
