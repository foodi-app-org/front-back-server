import { ensure, roundedCashRefund } from './refund-math'
import type {
 RefundOriginalPayment, RefundSaleSnapshot, StoredRefund
} from './repositories/sale-refunds.repository'

/** Parte de una devolución que vuelve por uno de los medios con que se pagó la venta. */
export interface PlannedLeg {
  payment: RefundOriginalPayment
  position: number
  /** Mercancía que se devuelve por este medio. */
  amountMinor: bigint
  /** Dinero que se entrega; solo el efectivo de un cobro redondeado difiere del importe. */
  settlementMinor: bigint
}

export const isMixed = (sale: RefundSaleSnapshot): boolean => (sale.payments?.length ?? 0) > 1

/** Lo ya devuelto (o en curso) por cada pago original. */
function returnedByPayment (existing: readonly StoredRefund[]): Map<string, bigint> {
  const totals = new Map<string, bigint>()
  const add = (id: string, amount: string): void => { totals.set(id, (totals.get(id) ?? 0n) + BigInt(amount)) }

  for (const refund of existing) {
    if (refund.status === 'CANCELLED') continue
    if (refund.legs?.length) for (const leg of refund.legs) add(leg.originalPaymentId, leg.amountMinor)
    else add(refund.originalPaymentId, refund.amountMinor)
  }

  return totals
}

/** Medio por el que sigue la devolución: el efectivo mientras quede por entregar; después, el electrónico. */
export function nextRefundKind (payments: ReadonlyArray<{ paymentKind: string, amountAppliedMinor: bigint }>, refunds: ReadonlyArray<{ status: string, legs?: ReadonlyArray<{ paymentKind: string, amountMinor: string }> | null }>): string {
  const cash = payments.filter(({ paymentKind }) => paymentKind === 'CASH')
  const electronic = payments.find(({ paymentKind }) => paymentKind !== 'CASH')
  const delivered = refunds.filter(({ status }) => status !== 'CANCELLED').flatMap(({ legs }) => legs ?? []).filter(leg => leg.paymentKind === 'CASH').reduce((sum, leg) => sum + BigInt(leg.amountMinor), 0n)

  return electronic && cash.reduce((sum, payment) => sum + payment.amountAppliedMinor, 0n) <= delivered ? electronic.paymentKind : (cash[0] ?? payments[0]).paymentKind
}

/**
 * Reparte la devolución de una venta mixta entre sus pagos: primero el efectivo, después los electrónicos, y nunca más de lo
 * que entró por cada uno. El redondeo solo existe en el efectivo. Lo que no se puede entregar en monedas pasa al medio
 * electrónico si allí cabe: es dinero exacto, no un redondeo.
 * @param unitMinor Moneda mínima del turno; null si no hay caja elegida.
 */
export function planLegs (sale: RefundSaleSnapshot, existing: readonly StoredRefund[], totalMinor: bigint, unitMinor: bigint | null): PlannedLeg[] {
  const before = returnedByPayment(existing)
  const cash = (payment: RefundOriginalPayment): boolean => payment.paymentKind === 'CASH'
  const payments = [...sale.payments ?? [sale.payment]].sort((a, b) => Number(cash(b)) - Number(cash(a)) || (a.id < b.id ? -1 : 1))
  const room = payments.map(payment => payment.amountAppliedMinor - (before.get(payment.id) ?? 0n))
  const legs: PlannedLeg[] = []
  let left = totalMinor

  payments.forEach((payment, index) => {
    const returned = before.get(payment.id) ?? 0n
    const rounded = payment.settlementAmountMinor !== payment.amountAppliedMinor
    let amount = left < room[index] ? left : room[index]

    if (cash(payment) && !rounded && unitMinor !== null) {
      const loose = amount % unitMinor
      const later = room.slice(index + 1).reduce((sum, value) => sum + value, 0n)

      if (left - amount + loose <= later) amount -= loose
    }
    if (amount <= 0n) return
    left -= amount
    const net = payment.amountAppliedMinor < sale.netMinor ? payment.amountAppliedMinor : sale.netMinor
    const physical = net - (payment.amountAppliedMinor - payment.settlementAmountMinor)

    legs.push({ payment, position: legs.length, amountMinor: amount,
      settlementMinor: cash(payment) && rounded && unitMinor !== null
        ? roundedCashRefund({ netMinor: net, physicalNetMinor: physical > 0n ? physical : 0n, unitMinor, refundedBeforeMinor: returned, amountMinor: amount })
        : amount })
  })
  // Solo queda mercancía en cortesía: no hay dinero que mover, pero la devolución y su inventario se registran igual.
  if (totalMinor === 0n) {
    const kind = nextRefundKind(payments, existing)

    legs.push({ payment: payments.find(({ paymentKind }) => paymentKind === kind)!, position: 0, amountMinor: 0n, settlementMinor: 0n })
  }
  ensure(left === 0n, 'REFUND_AMOUNT', 'La devolución supera lo que queda de los pagos de la venta')

  return legs
}
