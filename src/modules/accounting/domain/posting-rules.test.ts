/** @jest-environment node */
import {
 calculateDeliveryDistribution, computeSaleSettlement, type DeliveryMode, minor, type SaleSettlement
} from 'exact-cart-totals'

import {
 AccountingError, type EntryDraft,normalizeDraft
} from './journal'
import {
 cashMovementEntry, closingVarianceEntry, openingEntry, type PaymentFacts,saleCollectionEntry
} from './posting-rules'

const payment = (over: Partial<PaymentFacts> = {}): PaymentFacts => ({
  id: 'pay-1', saleId: 'sale-1', sessionId: 'ses-1', paymentKind: 'CASH', direction: 'COLLECTION',
  amountAppliedMinor: '10000000', settlementAmountMinor: '10000000', roundingDeltaMinor: '0',
  actorId: 'u1', confirmedAt: '2026-11-29T15:00:00.000Z', ...over
})
const settlement = (over: Partial<SaleSettlement> = {}): SaleSettlement => ({
  classification: 'UNKNOWN', mode: null, currency: 'COP', policyVersion: null,
  merchandiseNet: '100000.00', tip: '0.00', posCharge: '0.00', checkoutTotal: '100000.00',
  customerFee: null, customerTotal: null, externalCharge: null, deliveryRevenue: null,
  merchantRevenue: null, thirdPartyPayable: null, merchantCost: null, ...over
})
const side = (draft: EntryDraft | null, concept: string) => {
  const line = normalizeDraft(draft!).lines.find(l => l.concept === concept)

  return line ? line.debitMinor - line.creditMinor : 0n
}

describe('normalizeDraft', () => {
  const base: EntryDraft = { sourceType: 'CASH_MOVEMENT', sourceId: 'm1', accountingDate: '2026-11-29', description: 'x', createdBy: 'u', lines: [] }

  it('rechaza un asiento descuadrado', () => {
    expect(() => normalizeDraft({ ...base, lines: [
      { concept: 'COLLECTION_CASH', debitMinor: 100n, creditMinor: 0n },
      { concept: 'SALES_REVENUE', debitMinor: 0n, creditMinor: 99n }
    ] })).toThrow(expect.objectContaining({ code: 'ACCOUNTING_UNBALANCED' }))
  })

  it('rechaza líneas con débito y crédito a la vez, o negativas', () => {
    expect(() => normalizeDraft({ ...base, lines: [
      { concept: 'COLLECTION_CASH', debitMinor: 100n, creditMinor: 100n },
      { concept: 'SALES_REVENUE', debitMinor: 0n, creditMinor: 0n }
    ] })).toThrow(AccountingError)
    expect(() => normalizeDraft({ ...base, lines: [
      { concept: 'COLLECTION_CASH', debitMinor: -1n, creditMinor: 0n },
      { concept: 'SALES_REVENUE', debitMinor: 0n, creditMinor: -1n }
    ] })).toThrow(expect.objectContaining({ code: 'ACCOUNTING_NEGATIVE_AMOUNT' }))
  })

  it('descarta las líneas en cero', () => {
    const draft = normalizeDraft({ ...base, lines: [
      { concept: 'COLLECTION_CASH', debitMinor: 5n, creditMinor: 0n },
      { concept: 'TIPS_PAYABLE', debitMinor: 0n, creditMinor: 0n },
      { concept: 'SALES_REVENUE', debitMinor: 0n, creditMinor: 5n }
    ] })

    expect(draft.lines).toHaveLength(2)
  })
})

it('contabiliza un cobro con fecha ISO si ICU usa barras y coloca el mes primero', () => {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit'
  })
  const dateTimeFormat = jest.spyOn(Intl, 'DateTimeFormat').mockReturnValue(formatter)

  try {
    const draft = saleCollectionEntry(payment({ confirmedAt: '2026-11-30T03:00:00Z' }), settlement())

    expect(normalizeDraft(draft!).accountingDate).toBe('2026-11-29')
  } finally {
    dateTimeFormat.mockRestore()
  }
})

describe('saleCollectionEntry', () => {
  it('la propina es una obligación con el personal, no un ingreso', () => {
    const draft = saleCollectionEntry(payment({ amountAppliedMinor: '11000000', settlementAmountMinor: '11000000' }),
      settlement({ tip: '10000.00', checkoutTotal: '110000.00' }))

    expect(side(draft, 'COLLECTION_CASH')).toBe(11000000n)
    expect(side(draft, 'SALES_REVENUE')).toBe(-10000000n)
    expect(side(draft, 'TIPS_PAYABLE')).toBe(-1000000n)
  })

  // Real settlements from exact-cart-totals, one per delivery mode. A hand-written
  // settlement once hid a wrong field (merchantRevenue is merchandise + own delivery).
  const real = (mode: DeliveryMode, fee: string, providerCost: string | null = null) => computeSaleSettlement({
    merchandiseNet: '100000.00', tip: '0.00',
    deliveryTerms: { mode, currency: 'COP', policyVersion: 1, ...calculateDeliveryDistribution(mode, fee, providerCost) }
  })
  const paid = (s: SaleSettlement) => payment({ amountAppliedMinor: String(minor(s.checkoutTotal)), settlementAmountMinor: String(minor(s.checkoutTotal)) })

  it('retiro en tienda (sin domicilio): solo mercancía', () => {
    const s = real('NONE', '0.00')
    const draft = saleCollectionEntry(paid(s), s)

    expect(side(draft, 'SALES_REVENUE')).toBe(-10000000n)
    expect(side(draft, 'DELIVERY_REVENUE')).toBe(0n)
    expect(side(draft, 'COLLECTION_CASH')).toBe(10000000n)
  })

  it('domicilio propio: el cargo es ingreso del comercio', () => {
    const s = real('MERCHANT', '8000.00')
    const draft = saleCollectionEntry(paid(s), s)

    expect(side(draft, 'DELIVERY_REVENUE')).toBe(-800000n)
    expect(side(draft, 'THIRD_PARTY_PAYABLE')).toBe(0n)
    expect(side(draft, 'COLLECTION_CASH')).toBe(10800000n)
  })

  it('domicilio propio con proveedor externo: el costo del proveedor no entra en el cobro', () => {
    const s = real('MERCHANT_EXTERNAL', '8000.00', '6000.00')
    const draft = saleCollectionEntry(paid(s), s)

    expect(side(draft, 'DELIVERY_REVENUE')).toBe(-800000n)
    expect(side(draft, 'COLLECTION_CASH')).toBe(10800000n)
  })

  it('domicilio cobrado para un tercero: es una obligación, no un ingreso', () => {
    const s = real('THIRD_PARTY_COLLECTED', '5000.00')
    const draft = saleCollectionEntry(paid(s), s)

    expect(side(draft, 'THIRD_PARTY_PAYABLE')).toBe(-500000n)
    expect(side(draft, 'DELIVERY_REVENUE')).toBe(0n)
  })

  it.each(['THIRD_PARTY_DIRECT', 'MERCHANT_SUBSIDIZED', 'MERCHANT_SUBSIDIZED_EXTERNAL'] as const)(
    'modalidad %s: el POS no cobra domicilio', mode => {
      const s = real(mode, mode === 'THIRD_PARTY_DIRECT' ? '5000.00' : '0.00', mode === 'THIRD_PARTY_DIRECT' ? null : '4000.00')
      const draft = saleCollectionEntry(paid(s), s)

      expect(side(draft, 'COLLECTION_CASH')).toBe(10000000n)
      expect(side(draft, 'SALES_REVENUE')).toBe(-10000000n)
    })

  it('nunca adivina el dueño de un cargo antiguo sin clasificar', () => {
    const draft = saleCollectionEntry(payment({ amountAppliedMinor: '10500000', settlementAmountMinor: '10500000' }),
      settlement({ posCharge: '5000.00', checkoutTotal: '105000.00' }))

    expect(side(draft, 'UNCLASSIFIED_CHARGES')).toBe(-500000n)
    expect(side(draft, 'DELIVERY_REVENUE')).toBe(0n)
  })

  it('el redondeo de efectivo hacia abajo lo absorbe el comercio', () => {
    const draft = saleCollectionEntry(payment({ amountAppliedMinor: '10002000', settlementAmountMinor: '10000000' }),
      settlement({ merchandiseNet: '100020.00', checkoutTotal: '100020.00' }))

    expect(side(draft, 'COLLECTION_CASH')).toBe(10000000n)
    expect(side(draft, 'CASH_ROUNDING')).toBe(2000n)
    expect(side(draft, 'SALES_REVENUE')).toBe(-10002000n)
  })

  it('el redondeo de efectivo hacia arriba queda a favor del comercio (crédito en 5395) y la venta no cambia', () => {
    const draft = saleCollectionEntry(payment({ amountAppliedMinor: '10002000', settlementAmountMinor: '10005000', roundingDeltaMinor: '3000' }),
      settlement({ merchandiseNet: '100020.00', checkoutTotal: '100020.00' }))

    expect(side(draft, 'COLLECTION_CASH')).toBe(10005000n)
    expect(side(draft, 'CASH_ROUNDING')).toBe(-3000n)
    expect(side(draft, 'SALES_REVENUE')).toBe(-10002000n)
    expect(draft.lines.every(line => line.debitMinor >= 0n && line.creditMinor >= 0n)).toBe(true)
  })

  it('rechaza un desglose que no coincide con el pago', () => {
    expect(() => saleCollectionEntry(payment(), settlement({ checkoutTotal: '99999.00' })))
      .toThrow(expect.objectContaining({ code: 'ACCOUNTING_SETTLEMENT_MISMATCH' }))
  })

  it('una tarjeta va a fondos por liquidar, no a caja', () => {
    const draft = saleCollectionEntry(payment({ paymentKind: 'CARD' }), settlement())

    expect(side(draft, 'COLLECTION_CARD')).toBe(10000000n)
    expect(side(draft, 'COLLECTION_CASH')).toBe(0n)
  })
})

describe('caja', () => {
  const movement = { id: 'm1', sessionId: 's', actorId: 'u', createdAt: '2026-11-29T15:00:00.000Z', amountMinor: '100000' }

  it('los movimientos ligados a un pago no generan asiento propio', () => {
    expect(cashMovementEntry({ ...movement, type: 'SALE_CASH', direction: 'IN', paymentId: 'p' })).toBeNull()
  })

  it('un ingreso manual es un traslado, no un ingreso', () => {
    const draft = cashMovementEntry({ ...movement, type: 'MANUAL_IN', direction: 'IN' })

    expect(side(draft, 'CASH_IN_TRANSIT')).toBe(-100000n)
  })

  it('R7.02: pago a proveedor sin clasificación se rechaza; clasificado va a gasto o anticipo, nunca a 2205', () => {
    const out = { ...movement, type: 'SUPPLIER_PAYMENT', direction: 'OUT' as const }

    for (const accountingConcept of [undefined, null, 'ACCOUNTS_PAYABLE', 'SALES_REVENUE']) {
      expect(() => cashMovementEntry({ ...out, accountingConcept })).toThrow(expect.objectContaining({ code: 'ACCOUNTING_SUPPLIER_PAYMENT_UNCLASSIFIED' }))
    }
    const expense = cashMovementEntry({ ...out, accountingConcept: 'OPERATING_EXPENSES' })

    expect(side(expense, 'OPERATING_EXPENSES')).toBe(100000n)
    expect(side(expense, 'COLLECTION_CASH')).toBe(-100000n)
    const advance = cashMovementEntry({ ...out, accountingConcept: 'SUPPLIER_ADVANCES' })

    expect(side(advance, 'SUPPLIER_ADVANCES')).toBe(100000n)
    expect(side(advance, 'ACCOUNTS_PAYABLE')).toBe(0n)
  })

  it('R6.03: pago de propinas Dr 28150501 / Cr 1105', () => {
    const draft = cashMovementEntry({ ...movement, type: 'TIP_PAYOUT', direction: 'OUT' })

    expect(draft!.lines.map(l => [l.concept, l.debitMinor, l.creditMinor])).toEqual([
      ['COLLECTION_CASH', 0n, 100000n], ['TIPS_PAYABLE', 100000n, 0n]])
  })

  it('abrir con la base del turno anterior solo registra la diferencia de conteo', () => {
    const base = { sessionId: 's', registerId: 'r', openingMinor: '10000000', actorId: 'u', openedAt: '2026-11-29T15:00:00.000Z' }

    expect(openingEntry({ ...base, source: 'PREVIOUS_SESSION', openingVarianceMinor: '0' })).toBeNull()
    const draft = openingEntry({ ...base, source: 'PREVIOUS_SESSION', openingVarianceMinor: '-50000' })

    expect(side(draft, 'COLLECTION_CASH')).toBe(-50000n)
    expect(side(draft, 'CASH_OVER_SHORT')).toBe(50000n)
  })

  it('un cierre cuadrado no genera asiento de diferencia', () => {
    expect(closingVarianceEntry({ sessionId: 's', registerId: 'r', varianceMinor: '0', actorId: 'u', closedAt: '2026-11-29T15:00:00.000Z' })).toBeNull()
  })

  it('la fecha contable usa el día del comercio, no el de UTC', () => {
    // 2026-11-30 03:00 UTC is still 2026-11-29 in Bogotá.
    const draft = cashMovementEntry({ ...movement, type: 'EXPENSE', direction: 'OUT', createdAt: '2026-11-30T03:00:00.000Z' })

    expect(draft!.accountingDate).toBe('2026-11-29')
  })
})

describe('C10: sobrante de caja como ingreso desde la fecha de corte', () => {
  const { CASH_SURPLUS_INCOME_FROM, cashVarianceConcept } = require('./posting-rules') as typeof import('./posting-rules')
  const lines = (draft: EntryDraft | null) => draft!.lines.map(l => [l.concept, l.debitMinor, l.creditMinor])
  const closing = (varianceMinor: string, closedAt: string) => closingVarianceEntry({ sessionId: 's', registerId: 'r', varianceMinor, actorId: 'u', closedAt })
  const opening = (openingVarianceMinor: string, openedAt: string) =>
    openingEntry({ sessionId: 's', registerId: 'r', openingMinor: '10000000', actorId: 'u', openedAt, source: 'PREVIOUS_SESSION', openingVarianceMinor })
  // La fecha contable es el día civil de Bogotá: 2026-12-05T05:00Z es el primer instante del 5 de diciembre.
  const BEFORE = '2026-12-05T04:59:59.000Z'
  const FROM = '2026-12-05T05:00:00.000Z'

  it('la fecha de corte es 2026-12-05', () => {
    expect(CASH_SURPLUS_INCOME_FROM).toBe('2026-12-05')
    expect(cashVarianceConcept(1n, '2026-12-04')).toBe('CASH_OVER_SHORT')
    expect(cashVarianceConcept(1n, '2026-12-05')).toBe('CASH_SURPLUS')
    expect(cashVarianceConcept(1n, '2027-01-01')).toBe('CASH_SURPLUS')
  })

  it('cierre con sobrante: antes del corte acredita faltantes (regla anterior); desde el corte acredita el ingreso', () => {
    expect(lines(closing('30000', BEFORE))).toEqual([['COLLECTION_CASH', 30000n, 0n], ['CASH_OVER_SHORT', 0n, 30000n]])
    expect(closing('30000', BEFORE)!.accountingDate).toBe('2026-12-04')
    expect(lines(closing('30000', FROM))).toEqual([['COLLECTION_CASH', 30000n, 0n], ['CASH_SURPLUS', 0n, 30000n]])
    expect(closing('30000', FROM)!.accountingDate).toBe('2026-12-05')
  })

  it('cierre con faltante: siempre al gasto, antes y después del corte', () => {
    for (const at of [BEFORE, FROM, '2027-06-01T15:00:00.000Z']) {
      expect(lines(closing('-30000', at))).toEqual([['COLLECTION_CASH', 0n, 30000n], ['CASH_OVER_SHORT', 30000n, 0n]])
    }
  })

  it('apertura con diferencia de conteo sigue la misma regla', () => {
    expect(lines(opening('20000', BEFORE))).toEqual([['COLLECTION_CASH', 20000n, 0n], ['CASH_OVER_SHORT', 0n, 20000n]])
    expect(lines(opening('20000', FROM))).toEqual([['COLLECTION_CASH', 20000n, 0n], ['CASH_SURPLUS', 0n, 20000n]])
    expect(lines(opening('-20000', FROM))).toEqual([['COLLECTION_CASH', 0n, 20000n], ['CASH_OVER_SHORT', 20000n, 0n]])
  })

  it('reintentar un cierre anterior al corte reproduce el mismo borrador (misma huella)', () => {
    const { fingerprint } = require('../application/ledger') as typeof import('../application/ledger')
    const first = normalizeDraft(closing('30000', '2026-12-01T20:00:00.000Z')!)
    const retry = normalizeDraft(closing('30000', '2026-12-01T20:00:00.000Z')!)

    expect(fingerprint(retry)).toBe(fingerprint(first))
    expect(first.lines.map(l => l.concept)).toEqual(['COLLECTION_CASH', 'CASH_OVER_SHORT'])
  })
})
