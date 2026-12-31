/** @jest-environment node */
import type { SaleSettlement } from 'exact-cart-totals'
import { formatMinor } from '@modules/accounting/application/accounting-queries'
import { type Concept,DEFAULT_ACCOUNTS, DEFAULT_MAPPINGS } from '@modules/accounting/domain/chart'
import { credit, debit, type EntryDraft,normalizeDraft } from '@modules/accounting/domain/journal'
import { type PaymentFacts,refundEntry, saleCollectionEntry } from '@modules/accounting/domain/posting-rules'

import {
 buildProfitAndLoss as build, type LedgerAccountTotals, PL_CONCEPTS, type PlConcept,profitAndLossRows
} from '../infrastructure/data/report-data.helpers'

jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: jest.fn() }))

/** Trial balance (per account, as accounting `trialBalance` returns it) of the persisted drafts. */
const trial = (...drafts: EntryDraft[]): LedgerAccountTotals[] => {
  const totals = new Map<string, { code: string, type: string, d: bigint, c: bigint }>()

  for (const line of drafts.flatMap(draft => normalizeDraft(draft).lines)) {
    const account = DEFAULT_ACCOUNTS.find(a => a.key === DEFAULT_MAPPINGS[line.concept as Concept])

    if (!account) throw new Error(`sin cuenta para ${line.concept}`)
    const t = totals.get(account.code) ?? { code: account.code, type: account.type, d: 0n, c: 0n }

    t.d += line.debitMinor
    t.c += line.creditMinor
    totals.set(account.code, t)
  }

  return [...totals.values()].map(t => ({ code: t.code, type: t.type, debit: formatMinor(t.d), credit: formatMinor(t.c) }))
}
/** Concept → account code of the default chart (what accounting_mappings holds without remapping). */
const DEFAULT_CONCEPTS = new Map<string, PlConcept>(PL_CONCEPTS.map(concept =>
  [DEFAULT_ACCOUNTS.find(a => a.key === DEFAULT_MAPPINGS[concept])!.code, concept]))
const buildProfitAndLoss = (rows: readonly LedgerAccountTotals[]) => build(rows, DEFAULT_CONCEPTS)
const payment = (over: Partial<PaymentFacts>): PaymentFacts => ({
  id: 'pay-1', saleId: 'sale-1', sessionId: 'ses-1', paymentKind: 'CASH', direction: 'COLLECTION',
  amountAppliedMinor: '89900', settlementAmountMinor: '89900', roundingDeltaMinor: '0',
  actorId: 'u1', confirmedAt: '2026-11-20T15:00:00.000Z', ...over
})
const settlement: SaleSettlement = {
  classification: 'UNKNOWN', mode: null, currency: 'COP', policyVersion: null,
  merchandiseNet: '899.00', tip: '0.00', posCharge: '0.00', checkoutTotal: '899.00',
  customerFee: null, customerTotal: null, externalCharge: null, deliveryRevenue: null,
  merchantRevenue: null, thirdPartyPayable: null, merchantCost: null
}
const inc = { engineVersion: 1, lines: [{ taxCode: 'INC_8', taxMinor: 6659n }] }
// Venta INC 8 % incluido de $899 (Dr caja 899 / Cr 4135 832,41 + Cr 2495 66,59).
const sale = saleCollectionEntry(payment({}), settlement, inc)
// Su devolución total en diciembre (Dr 4175 832,41 + Dr 2495 66,59 / Cr caja 899).
const refund = refundEntry(payment({ id: 'pay-r1', direction: 'REFUND', confirmedAt: '2026-12-02T15:00:00.000Z' }), inc)

describe('financial.profit — P&G desde el diario (R3.04)', () => {
  it('venta INC $899 sin costo: ingresos 832,41 y utilidad 832,41; el INC (2495) no es ingreso; margen no disponible', () => {
    const pl = buildProfitAndLoss(trial(sale))

    expect(pl).toMatchObject({
      operatingRevenueMinor: 83241n, salesReturnsMinor: 0n, netRevenueMinor: 83241n,
      costOfSalesMinor: 0n, costRecorded: false, grossProfitMinor: 83241n,
      expensesMinor: 0n, operatingProfitMinor: 83241n, netProfitMinor: 83241n, grossMarginBasisPoints: null,
      incompleteReasons: ['sin costo de ventas']
    })
    expect(profitAndLossRows(pl)).toEqual([
      { line: 'Ingresos operacionales (ventas y domicilios)', amount: 832.41 },
      { line: 'Devoluciones en ventas', amount: 0 },
      { line: 'Ingresos operacionales netos', amount: 832.41 },
      { line: 'Costo de ventas (6) — sin costo registrado', amount: 0 },
      // H10 (RT-02-01): sin costo de ventas ningún total se rotula "Utilidad".
      { line: 'Ingresos netos (sin costo de ventas)', amount: 832.41 },
      { line: 'Gastos (5, incluye redondeo 5395)', amount: 0 },
      { line: 'Ingresos operacionales menos gastos (sin costo de ventas)', amount: 832.41 },
      { line: 'Otros ingresos', amount: 0 },
      { line: 'Ingresos menos gastos registrados (sin costo de ventas)', amount: 832.41 }
    ])
  })

  it('la devolución en el mes siguiente resta en 4175 de ese mes; en el acumulado la utilidad queda en 0', () => {
    expect(buildProfitAndLoss(trial(refund))).toMatchObject({ operatingRevenueMinor: 0n, salesReturnsMinor: 83241n, netRevenueMinor: -83241n, netProfitMinor: -83241n })
    expect(buildProfitAndLoss(trial(sale, refund))).toMatchObject({ operatingRevenueMinor: 83241n, salesReturnsMinor: 83241n, netRevenueMinor: 0n, netProfitMinor: 0n, grossMarginBasisPoints: null })
  })

  it('redondeo 5395 es gasto, propina 28150501 no es ingreso, domicilio 41359501 es ingreso operacional; utilidad = Σ ingreso − Σ costo − Σ gasto', () => {
    const extra: EntryDraft = {
      sourceType: 'CASH_MOVEMENT', sourceId: 'x', accountingDate: '2026-11-20', description: 'x', createdBy: 'u1',
      lines: [debit('COLLECTION_CASH', 15000n), debit('CASH_ROUNDING', 31n),
        credit('TIPS_PAYABLE', 5000n), credit('DELIVERY_REVENUE', 10031n)]
    }
    const pl = buildProfitAndLoss(trial(sale, extra))

    expect(pl).toMatchObject({ operatingRevenueMinor: 83241n + 10031n, expensesMinor: 31n, operatingProfitMinor: 93241n, otherIncomeMinor: 0n, netProfitMinor: 93241n })
  })

  // H3: clasificación por concepto contable, no por código. Domicilio como operacional: pendiente de validación del contador.
  it('domicilio de $5.000 dentro de ingresos operacionales, sobre la utilidad operacional', () => {
    const pl = buildProfitAndLoss([
      { code: '4135', type: 'INCOME', debit: '0.00', credit: '10000.00' },
      { code: '41359501', type: 'INCOME', debit: '0.00', credit: '5000.00' },
      { code: '4295', type: 'INCOME', debit: '0.00', credit: '700.00' }
    ])

    expect(pl).toMatchObject({ operatingRevenueMinor: 1500000n, netRevenueMinor: 1500000n, operatingProfitMinor: 1500000n, otherIncomeMinor: 70000n, netProfitMinor: 1570000n })
  })

  it('cuentas remapeadas fuera de 41 conservan su concepto: devoluciones en 4296 siguen restando', () => {
    const remapped = new Map<string, PlConcept>([['4120', 'SALES_REVENUE'], ['4296', 'SALES_RETURNS'], ['41359501', 'DELIVERY_REVENUE']])
    const pl = build([
      { code: '4120', type: 'INCOME', debit: '0.00', credit: '10000.00' },
      { code: '4296', type: 'INCOME', debit: '1200.00', credit: '0.00' },
      // 4135 sin concepto en este tenant: ya no es ingreso operacional.
      { code: '4135', type: 'INCOME', debit: '0.00', credit: '300.00' }
    ], remapped)

    expect(pl).toMatchObject({ operatingRevenueMinor: 1000000n, salesReturnsMinor: 120000n, netRevenueMinor: 880000n, operatingProfitMinor: 880000n, otherIncomeMinor: 30000n, netProfitMinor: 910000n })
  })

  it('con más devoluciones que ventas no hay margen: pérdida ÷ ingreso negativo daría uno positivo', () => {
    const pl = buildProfitAndLoss([...trial(refund), { code: '6135', type: 'COST', debit: '0.00', credit: '400.00' }])

    expect(pl.netRevenueMinor).toBeLessThan(0n)
    expect(pl).toMatchObject({ costRecorded: true, incompleteReasons: [], grossMarginBasisPoints: null })
  })

  it('con costo registrado el margen bruto sale en puntos básicos con redondeo explícito', () => {
    // 6135 aún no tiene concepto de asiento (R7.04): se agrega su total como lo daría el balance.
    const pl = buildProfitAndLoss([...trial(sale), { code: '6135', type: 'COST', debit: '400.00', credit: '0.00' }])

    // 43.241 / 83.241 = 51,9468…% → 5195 pb.
    expect(pl).toMatchObject({ costOfSalesMinor: 40000n, costRecorded: true, grossProfitMinor: 43241n, grossMarginBasisPoints: 5195n, incompleteReasons: [] })
    // H10: con costo, el P&G completo vuelve a rotular utilidad.
    expect(profitAndLossRows(pl).map(r => r.line).filter(l => l.startsWith('Utilidad'))).toEqual(['Utilidad bruta', 'Utilidad operacional', 'Utilidad del periodo'])
  })

  it('un periodo sin movimientos es completo: no hay costo de ventas que esperar y se rotula utilidad', () => {
    const pl = buildProfitAndLoss([])

    expect(pl).toMatchObject({ netProfitMinor: 0n, costRecorded: false, grossMarginBasisPoints: null, incompleteReasons: [] })
    expect(profitAndLossRows(pl).map(r => r.line)).toContain('Utilidad del periodo')
    expect(profitAndLossRows(pl).map(r => r.line)).toContain('Costo de ventas (6)')
  })

  it('solo gastos, sin ventas: resultado completo (pérdida) aunque no haya costo de ventas', () => {
    const pl = buildProfitAndLoss([{ code: '5195', type: 'EXPENSE', debit: '120.00', credit: '0.00' }])

    expect(pl).toMatchObject({ expensesMinor: 12000n, netProfitMinor: -12000n, incompleteReasons: [] })
  })

  it('una devolución sin costo en el periodo sigue marcando el resultado como incompleto', () => {
    const pl = buildProfitAndLoss(trial(refund))

    expect(pl.incompleteReasons).toEqual(['sin costo de ventas'])
  })

  it('costo parcial (unidades vendidas sin costo): incompleto y sin margen, que saldría inflado', () => {
    const rows = [...trial(sale), { code: '6135', type: 'COST', debit: '400.00', credit: '0.00' }]
    const pl = build(rows, DEFAULT_CONCEPTS, { uncostedUnits: 3 })

    expect(pl).toMatchObject({ costRecorded: true, grossMarginBasisPoints: null, incompleteReasons: ['unidades vendidas sin costo registrado'] })
    expect(profitAndLossRows(pl).map(r => r.line)).toContain('Costo de ventas (6)')
    expect(profitAndLossRows(pl).map(r => r.line).some(l => l.startsWith('Utilidad'))).toBe(false)
    // Sin unidades pendientes el mismo periodo es completo.
    expect(build(rows, DEFAULT_CONCEPTS, { uncostedUnits: 0 }).incompleteReasons).toEqual([])
  })

  it('lo trasladado a productos preparados va en su propia línea y no cambia el resultado', () => {
    const pl = buildProfitAndLoss([
      { code: '519540', type: 'EXPENSE', debit: '0.00', credit: '6444.00' },
      { code: '5195', type: 'EXPENSE', debit: '1000.00', credit: '0.00' }
    ])

    expect(pl).toMatchObject({ expensesMinor: -544400n, productionTransferMinor: 644400n, netProfitMinor: 544400n })
    const rows = profitAndLossRows(pl)

    expect(rows.find(r => r.line.startsWith('Gastos'))?.amount).toBe(-1000)
    expect(rows.find(r => r.line === 'Costo trasladado a productos preparados')?.amount).toBe(6444)
    expect(profitAndLossRows(buildProfitAndLoss([])).some(r => r.line.startsWith('Costo trasladado'))).toBe(false)
  })

  it('rechaza montos no exactos', () => {
    expect(() => buildProfitAndLoss([{ code: '4135', type: 'INCOME', debit: '1.5', credit: '0.00' }])).toThrow('Monto contable inválido')
  })
})
