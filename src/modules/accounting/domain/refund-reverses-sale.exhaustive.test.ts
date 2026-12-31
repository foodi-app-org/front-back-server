import {
 allocateMerchandise, refundDelta, refundTaxDelta, roundedCashRefund
} from '../../sales_refunds/domain/refund-math'
import { type EntryDraft, normalizeDraft } from './journal'
import {
 type PaymentFacts, refundEntry, saleCollectionEntry
} from './posting-rules'

/**
 * Complemento de la verificación formal (docs/audits/FORMAL-VERIFICATION-TLA.md): `saleCollectionEntry` y `refundEntry`
 * usan `Intl.DateTimeFormat`, que tla-ts 0.0.24 no modela. Esta prueba recorre de forma exhaustiva el mismo espacio
 * acotado que `formal/models/sales/refunds.tla.ts` (todas las secuencias de devoluciones parciales de dos líneas) con
 * las reglas reales de asiento y comprueba que venta + devoluciones dejan el diario en cero.
 */
const UNIT = 5000n // denominación mínima del turno: $50
const SOLD = [3, 2] as const
const payment = (over: Partial<PaymentFacts>): PaymentFacts => ({
  id: 'pay-sale', saleId: 'sale-1', sessionId: 'session-1', paymentKind: 'CASH', direction: 'COLLECTION',
  amountAppliedMinor: '0', settlementAmountMinor: '0', roundingDeltaMinor: '0', actorId: 'cashier', confirmedAt: '2026-12-22T15:00:00.000Z', ...over
})
const money = (value: bigint): string => `${value / 100n}.${String(value % 100n).padStart(2, '0')}`

type Balances = Map<string, bigint>
const post = (balances: Balances, draft: EntryDraft): void => {
  for (const line of normalizeDraft(draft).lines) balances.set(line.concept, (balances.get(line.concept) ?? 0n) + line.debitMinor - line.creditMinor)
}

describe('venta en efectivo devuelta por partes: el diario vuelve a cero (exhaustiva)', () => {
  const cases: Array<{ gross: [bigint, bigint], discount: bigint }> = []

  for (const gross of [[10100n, 5000n], [9999n, 3333n], [11937n, 4990n], [1n, 1n], [119n, 50n]] as Array<[bigint, bigint]>) {
    for (const discount of [0n, 1n, gross[0] / 2n, gross[0] + gross[1] - 1n]) cases.push({ gross, discount })
  }

  it.each(cases)('bruto $gross, descuento $discount', ({ gross, discount }) => {
    const net = gross[0] + gross[1] - discount
    const lines = allocateMerchandise([
      { lineId: 'a', soldQuantity: SOLD[0], grossMinor: gross[0] }, { lineId: 'b', soldQuantity: SOLD[1], grossMinor: gross[1] }
    ], net)
    const nets = [lines[0].netMinor, lines[1].netMinor]
    // IVA 19 % incluido en la línea A; la línea B no causa impuesto.
    const taxes = [nets[0] * 19n / 119n, 0n]
    const settled = net - (net % UNIT) // el redondeo de efectivo baja al múltiplo
    const settlement = { checkoutTotal: money(net), posCharge: '0.00', classification: 'CLASSIFIED', deliveryRevenue: '0.00', thirdPartyPayable: '0.00', merchandiseNet: money(net), tip: '0.00' }
    let sequences = 0
    const explore = (refunded: [number, number], paid: bigint, balances: Balances, step: number): void => {
      if (refunded[0] === SOLD[0] && refunded[1] === SOLD[1]) {
        sequences++
        expect(paid).toBe(net)
        // Todo devuelto: ingreso neto, impuesto por pagar, redondeo y caja quedan exactamente en cero.
        for (const [concept, balance] of balances) expect([concept, balance]).toEqual([concept, concept === 'SALES_REVENUE' || concept === 'SALES_RETURNS' ? balance : 0n])
        expect((balances.get('SALES_REVENUE') ?? 0n) + (balances.get('SALES_RETURNS') ?? 0n)).toBe(0n)

        return
      }
      for (const line of [0, 1] as const) {
        for (let qty = 1; refunded[line] + qty <= SOLD[line]; qty++) {
          const amount = refundDelta(nets[line], SOLD[line], refunded[line], qty)
          const tax = refundTaxDelta(nets[line], taxes[line], SOLD[line], refunded[line], qty)
          const cash = roundedCashRefund({ netMinor: net, physicalNetMinor: settled, unitMinor: UNIT, refundedBeforeMinor: paid, amountMinor: amount })

          expect(amount >= 0n && tax >= 0n && tax <= amount && cash >= 0n && cash % UNIT === 0n).toBe(true)
          const next = new Map(balances)

          // Un paso sin importe ni efectivo no mueve dinero: no genera asiento.
          if (amount !== 0n || cash !== 0n) {
            post(next, refundEntry(payment({ id: `refund-${step}-${line}-${qty}`, direction: 'REFUND', amountAppliedMinor: String(amount), settlementAmountMinor: String(cash), roundingDeltaMinor: String(cash - amount) }),
              { engineVersion: 1, lines: [{ taxCode: 'IVA_19', taxMinor: tax }] }))
          }
          const after: [number, number] = line === 0 ? [refunded[0] + qty, refunded[1]] : [refunded[0], refunded[1] + qty]

          explore(after, paid + amount, next, step + 1)
        }
      }
    }
    const opening: Balances = new Map()

    post(opening, saleCollectionEntry(payment({ amountAppliedMinor: String(net), settlementAmountMinor: String(settled), roundingDeltaMinor: String(settled - net) }),
      settlement as never, { engineVersion: 1, lines: [{ taxCode: 'IVA_19', taxMinor: taxes[0] }] }))
    explore([0, 0], 0n, opening, 0)
    expect(sequences).toBeGreaterThan(0)
  })
})
