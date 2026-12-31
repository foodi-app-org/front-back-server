import { minor } from 'exact-cart-totals'

import { type PaymentFacts,saleCollectionEntry } from '../../accounting/domain/posting-rules'
import {
 inspectSale, type SaleSnapshot,summarize
} from './reconciliation'

/**
 * Cruce conciliación ↔ libro diario: la conciliación y el asiento de la venta leen el mismo desglose
 * (settlement de computePersistedSaleTotals). Si uno de los dos cambia su fórmula, estas pruebas fallan.
 */
const iva = { code: 'IVA_19', kind: 'PERCENT' as const, rate: '19.0000', amountPerUnit: null, included: false }
const sale = (over: Partial<SaleSnapshot> = {}): SaleSnapshot => ({
  stPId: 'sale-1', pCodeRef: 'REF-1', createdAt: '2026-11-30T15:00:00.000Z', payId: 'pay-1', paymentName: 'Efectivo',
  totalProductsPrice: '10000.00', discountAmount: '0.00', netTotal: '11900.00', taxAdded: '1900.00', valueDelivery: 0, tip: 0, change: 0,
  deliverySnapshotIssue: 'DELIVERY_SNAPSHOT_MISSING',
  lines: [{ shoppingCartId: 'c1', idStore: 's', priceProduct: 10000, cantProducts: 1, free: false,
    products: { ProPrice: 10000, free: false, dataExtra: [] }, tax: iva }] as never,
  ...over
})
const payment = (appliedMinor: bigint): PaymentFacts => ({
  id: 'p1', saleId: 'sale-1', sessionId: 'cs1', paymentKind: 'CASH', direction: 'COLLECTION',
  amountAppliedMinor: String(appliedMinor), settlementAmountMinor: String(appliedMinor), roundingDeltaMinor: '0',
  actorId: 'u1', confirmedAt: '2026-11-30T15:00:00.000Z'
})
const sides = (concept: string, lines: ReturnType<typeof saleCollectionEntry>['lines']) => lines
  .filter(line => line.concept === concept)
  .reduce((acc, line) => ({ debit: acc.debit + line.debitMinor, credit: acc.credit + line.creditMinor }), { debit: 0n, credit: 0n })

describe('conciliación de cobros ↔ asiento de la venta', () => {
  it('IVA excluido $10.000 + 19 %: lo cobrado que concilia es lo que se debita, y el ingreso es la base', () => {
    const row = inspectSale(sale())

    expect(row.status).toBe('MATCHED')
    const payable = minor(row.recorded.payable!)
    const entry = saleCollectionEntry(payment(payable), row.settlement!, { engineVersion: 1, lines: [{ taxCode: 'IVA_19', taxMinor: minor('1900.00') }] })
    const debits = entry.lines.reduce((sum, line) => sum + line.debitMinor, 0n)
    const credits = entry.lines.reduce((sum, line) => sum + line.creditMinor, 0n)

    expect(debits).toBe(payable)
    expect(credits).toBe(payable)
    expect(sides('SALES_REVENUE', entry.lines).credit).toBe(minor('10000.00'))
    expect(sides('TAX_PAYABLE_VAT', entry.lines).credit).toBe(minor('1900.00'))
  })

  it('con propina: el total cobrado concilia y la propina va a la cuenta por pagar al personal, no al ingreso', () => {
    const row = inspectSale(sale({ tip: '2000.00' }))

    expect(row.status).toBe('MATCHED')
    expect(row.recorded.payable).toBe('13900.00')
    const entry = saleCollectionEntry(payment(minor(row.recorded.payable!)), row.settlement!, { engineVersion: 1, lines: [{ taxCode: 'IVA_19', taxMinor: minor('1900.00') }] })

    expect(sides('TIPS_PAYABLE', entry.lines).credit).toBe(minor('2000.00'))
    expect(sides('SALES_REVENUE', entry.lines).credit).toBe(minor('10000.00'))
  })

  it('un cobro que no coincide con lo conciliado no se asienta', () => {
    const row = inspectSale(sale())

    expect(() => saleCollectionEntry(payment(minor('11000.00')), row.settlement!, { engineVersion: 1, lines: [{ taxCode: 'IVA_19', taxMinor: minor('1900.00') }] }))
      .toThrow(expect.objectContaining({ code: 'ACCOUNTING_SETTLEMENT_MISMATCH' }))
  })

  it('el resumen suma exactamente las ventas (sin pérdida de centavos)', () => {
    const rows = [inspectSale(sale()), inspectSale(sale({ stPId: 'sale-2', pCodeRef: 'REF-2', tip: '0.50' }))]
    const summary = summarize(rows)

    expect(summary.recordedPayable).toBe('23800.50')
    expect(summary.recordedTip).toBe('0.50')
    expect(summary.delta).toBe('0.00')
  })
})
