/** @jest-environment node */
import type { SaleSettlement } from 'exact-cart-totals'
import { AccountingError, normalizeDraft, type EntryDraft } from './journal'
import { cashMovementEntry, closingVarianceEntry, openingEntry, saleCollectionEntry, type PaymentFacts } from './posting-rules'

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

describe('saleCollectionEntry', () => {
  it('la propina es una obligación con el personal, no un ingreso', () => {
    const draft = saleCollectionEntry(payment({ amountAppliedMinor: '11000000', settlementAmountMinor: '11000000' }),
      settlement({ tip: '10000.00', checkoutTotal: '110000.00' }))
    expect(side(draft, 'COLLECTION_CASH')).toBe(11000000n)
    expect(side(draft, 'SALES_REVENUE')).toBe(-10000000n)
    expect(side(draft, 'TIPS_PAYABLE')).toBe(-1000000n)
  })

  it('separa el domicilio propio del recaudado para terceros', () => {
    const draft = saleCollectionEntry(payment({ amountAppliedMinor: '10800000', settlementAmountMinor: '10800000' }),
      settlement({ classification: 'CLASSIFIED', posCharge: '8000.00', checkoutTotal: '108000.00', merchantRevenue: '3000.00', thirdPartyPayable: '5000.00' }))
    expect(side(draft, 'DELIVERY_REVENUE')).toBe(-300000n)
    expect(side(draft, 'THIRD_PARTY_PAYABLE')).toBe(-500000n)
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
