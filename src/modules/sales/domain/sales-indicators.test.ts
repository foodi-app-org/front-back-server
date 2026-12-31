import { buildFinancialActivity } from './financial-activity'
import {
 type RefundFact, type SaleFacts, settleSale
} from './sale-settlement'
import { computeSalesIndicators, divideHalfUp } from './sales-indicators'

const T0 = '2026-11-29T05:00:00.000Z' // 00:00 Bogotá
const T1 = '2026-11-30T05:00:00.000Z'
const at = (hours: number, day = T0) => new Date(Date.parse(day) + hours * 3_600_000).toISOString()
let seq = 0
const sale = (originalMinor: bigint, refunds: RefundFact[] = [], extra: Partial<SaleFacts> = {}): SaleFacts => ({
  saleId: `s${++seq}`, saleReference: `T-${seq}`, orderState: 4, createdAt: at(3),
  originalMinor, soldUnits: 1, refunds, ...extra
})
const done = (amountMinor: bigint, confirmedAt: string, units = 1): RefundFact =>
  ({ status: 'COMPLETED', amountMinor, units, confirmedAt, requestedAt: confirmedAt })
const pending = (amountMinor: bigint, requestedAt: string): RefundFact =>
  ({ status: 'PENDING_EXTERNAL', amountMinor, units: 1, confirmedAt: null, requestedAt })
const rejected = (amountMinor: bigint, requestedAt: string, cancelledAt: string): RefundFact =>
  ({ status: 'CANCELLED', amountMinor, units: 1, confirmedAt: null, cancelledAt, requestedAt })
const indicators = (cohort: SaleFacts[], cutoff = T1, periodRefunds = cohort.flatMap(s => s.refunds
  .filter(r => r.status === 'COMPLETED' && r.confirmedAt! >= T0 && r.confirmedAt! < T1)
  .map(r => ({ saleId: s.saleId, amountMinor: r.amountMinor }))), movements = []) =>
  computeSalesIndicators({ cohort, periodRefunds, movements, cutoff })

describe('settleSale', () => {
  it('venta sin devolución: PAID y neto = original', () => {
    expect(settleSale(sale(100000n))).toMatchObject({ state: 'PAID', netMinor: 100000n, refundPending: false })
  })

  it('pedido sin concluir no es venta; rechazado sin cobro es CANCELLED', () => {
    expect(settleSale(sale(5000n, [], { orderState: 1 }))).toMatchObject({ state: 'UNPAID', netMinor: 0n, originalMinor: 0n })
    expect(settleSale(sale(5000n, [], { orderState: 5 }))).toMatchObject({ state: 'CANCELLED', netMinor: 0n })
  })

  it('devoluciones parciales acumuladas hasta completar el total', () => {
    const s = sale(300000n, [done(100000n, at(4)), done(100000n, at(5)), done(100000n, at(6))], { soldUnits: 3 })

    expect(settleSale(s, at(4.5)).state).toBe('PARTIALLY_REFUNDED')
    expect(settleSale(s, at(5.5))).toMatchObject({ state: 'PARTIALLY_REFUNDED', netMinor: 100000n })
    expect(settleSale(s)).toMatchObject({ state: 'FULLY_REFUNDED', netMinor: 0n, returnedUnits: 3, lastRefundAt: at(6) })
  })

  it('el dinero decide: devolver todas las unidades sin todo el dinero sigue siendo parcial', () => {
    // e.g. a complement kept its price: units say "all", money says "not all".
    expect(settleSale(sale(150000n, [done(100000n, at(4), 1)], { soldUnits: 1 })).state).toBe('PARTIALLY_REFUNDED')
  })

  it('devolución monetaria total sin reposición de inventario (DAMAGED/NO_STOCK) sigue siendo total', () => {
    expect(settleSale(sale(100000n, [done(100000n, at(4), 1)])).state).toBe('FULLY_REFUNDED')
  })

  it('producto gratis: original 0, decide por unidades devueltas', () => {
    expect(settleSale(sale(0n, [], { soldUnits: 2 })).state).toBe('PAID')
    expect(settleSale(sale(0n, [done(0n, at(4), 1)], { soldUnits: 2 })).state).toBe('PARTIALLY_REFUNDED')
    expect(settleSale(sale(0n, [done(0n, at(4), 2)], { soldUnits: 2 })).state).toBe('FULLY_REFUNDED')
  })

  it('reembolso pendiente no cambia el estado financiero: solo marca refundPending', () => {
    const s = sale(100000n, [pending(100000n, at(4))])

    expect(settleSale(s)).toMatchObject({ state: 'PAID', refundPending: true, pendingRefundMinor: 100000n, netMinor: 100000n })
  })

  it('reembolso rechazado no cuenta ni queda pendiente', () => {
    expect(settleSale(sale(100000n, [rejected(100000n, at(4), at(5))]))).toMatchObject({ state: 'PAID', refundPending: false })
    // Before the rejection it was pending.
    expect(settleSale(sale(100000n, [rejected(100000n, at(4), at(5))]), at(4.5)).refundPending).toBe(true)
  })

  it('reconstruye el estado a una fecha de corte', () => {
    const s = sale(100000n, [done(100000n, at(30))])

    expect(settleSale(s, at(10)).state).toBe('PAID')
    expect(settleSale(s, at(31)).state).toBe('FULLY_REFUNDED')
  })

  it('un reembolso CANCELLED sin fecha se reporta y no queda pendiente para siempre', () => {
    const r = settleSale(sale(100000n, [{ status: 'CANCELLED', amountMinor: 100000n, units: 1, confirmedAt: null, cancelledAt: null, requestedAt: at(4) }]))

    expect(r).toMatchObject({ state: 'PAID', refundPending: false })
    expect(r.issues).toContain('REFUND_CANCELLATION_DATE_MISSING')
  })

  it('reporta, no corrige, una devolución por encima del original', () => {
    expect(settleSale(sale(100000n, [done(150000n, at(4))])).issues).toContain('REFUND_OVERALLOCATED')
  })
})

describe('computeSalesIndicators', () => {
  it('caso real T-12755564: 2 ventas, una cancelada el mismo día', () => {
    const r = indicators([sale(200000n), sale(100000n, [done(100000n, at(4))])])

    expect(r).toMatchObject({
      grossSalesAmountMinor: 300000n, grossSalesCount: 2, refundAmountMinor: 100000n, refundCount: 1,
      netSalesAmountMinor: 200000n, effectiveSalesCount: 1, fullyRefundedSalesCount: 1,
      partiallyRefundedSalesCount: 0, averageTicketMinor: 200000n
    })
  })

  it('devolución hoy de una venta de ayer: resta dinero hoy, no resta ventas de hoy', () => {
    const yesterday = sale(100000n, [done(100000n, at(4))], { createdAt: at(-10) })
    const today = sale(50000n)
    // Today's cohort holds only today's sale; the refund is a flow of today.
    const r = computeSalesIndicators({ cohort: [today], periodRefunds: [{ saleId: yesterday.saleId, amountMinor: 100000n }], movements: [], cutoff: T1 })

    expect(r).toMatchObject({ grossSalesCount: 1, effectiveSalesCount: 1, grossSalesAmountMinor: 50000n,
      refundAmountMinor: 100000n, netSalesAmountMinor: -50000n, averageTicketMinor: 50000n })
  })

  it('cierre histórico: ayer al cierre conserva la venta; hoy actualizado la marca devuelta', () => {
    const yesterday = sale(100000n, [done(100000n, at(4))], { createdAt: at(-10) })
    const atClose = computeSalesIndicators({ cohort: [yesterday], periodRefunds: [], movements: [], cutoff: T0 })
    const now = computeSalesIndicators({ cohort: [yesterday], periodRefunds: [], movements: [], cutoff: T1 })

    expect(atClose).toMatchObject({ effectiveSalesCount: 1, fullyRefundedSalesCount: 0, averageTicketMinor: 100000n })
    expect(now).toMatchObject({ effectiveSalesCount: 0, fullyRefundedSalesCount: 1, averageTicketMinor: 0n })
  })

  it('día con devoluciones y ninguna venta: neto negativo y ticket definido', () => {
    const r = computeSalesIndicators({ cohort: [], periodRefunds: [{ saleId: 'x', amountMinor: 70000n }], movements: [], cutoff: T1 })

    expect(r).toMatchObject({ grossSalesCount: 0, effectiveSalesCount: 0, netSalesAmountMinor: -70000n, averageTicketMinor: 0n })
  })

  it('ticket promedio con devoluciones parciales usa el neto de la cohorte', () => {
    const r = indicators([sale(100000n, [done(30000n, at(4))]), sale(50000n)])

    expect(r).toMatchObject({ effectiveSalesCount: 2, partiallyRefundedSalesCount: 1, effectiveNetAmountMinor: 120000n, averageTicketMinor: 60000n })
  })

  it('redondeo del ticket: mitad hacia arriba, entero exacto', () => {
    const r = indicators([sale(100n), sale(100n), sale(101n)]) // 301 / 3 = 100.33

    expect(r.averageTicketMinor).toBe(100n)
    expect(divideHalfUp(5n, 2n)).toBe(3n)
    expect(divideHalfUp(-5n, 2n)).toBe(-3n)
    expect(divideHalfUp(7n, 0n)).toBe(0n)
  })

  it('pedidos pendientes y cancelados sin pago no son ventas', () => {
    const r = indicators([sale(100000n, [], { orderState: 1 }), sale(100000n, [], { orderState: 5 }), sale(40000n)])

    expect(r).toMatchObject({ grossSalesCount: 1, effectiveSalesCount: 1, cancelledSalesCount: 1, grossSalesAmountMinor: 40000n })
  })

  it('pagos mixtos y reembolso externo: el dinero real viene de los movimientos', () => {
    const r = computeSalesIndicators({
      cohort: [sale(100000n)], periodRefunds: [], cutoff: T1,
      movements: [{ direction: 'COLLECTION', amountMinor: 60000n }, { direction: 'COLLECTION', amountMinor: 40000n },
        { direction: 'REFUND', amountMinor: 25000n }]
    })

    expect(r).toMatchObject({ totalCollectedMinor: 100000n, totalRefundedMinor: 25000n })
  })

  it('reembolso pendiente: no reduce el neto, se informa aparte', () => {
    const r = indicators([sale(100000n, [pending(40000n, at(4))])])

    expect(r).toMatchObject({ netSalesAmountMinor: 100000n, pendingRefundAmountMinor: 40000n, effectiveSalesCount: 1 })
  })

  it('una venta duplicada en la entrada no se cuenta dos veces', () => {
    const s = sale(100000n)
    const r = indicators([s, s])

    expect(r.grossSalesCount).toBe(1)
    expect(r.issues[0]).toMatch(/^DUPLICATE_SALE/)
  })
})

describe('buildFinancialActivity', () => {
  const row = (over: Partial<Parameters<typeof buildFinancialActivity>[0]['refunds'][number]>) => ({
    id: 'r1', saleId: 's1', saleReference: 'T-1', status: 'COMPLETED' as const, amountMinor: 100000n, reason: 'Error',
    requestedAt: at(4), requestedBy: 'u1', confirmedAt: at(4), confirmedBy: 'u1', cancelledAt: null, cancelledBy: null,
    cancelReason: null, cancellation: true, methodKind: 'CASH', methodName: 'Efectivo', ...over
  })
  const facts = { saleId: 's1', saleReference: 'T-1', orderState: 4, createdAt: at(3), originalMinor: 100000n, soldUnits: 1,
    refunds: [done(100000n, at(4))] }

  it('una devolución total confirmada es una notificación TOTAL con id estable', () => {
    const items = buildFinancialActivity({ refunds: [row({})], unpaid: [], sales: [facts], limit: 10 })

    expect(items).toEqual([expect.objectContaining({ id: 'refund:r1:COMPLETED', kind: 'REFUND_COMPLETED', scope: 'TOTAL',
      saleReference: 'T-1', amountMinor: 100000n, methodName: 'Efectivo', cancellation: true })])
    // Reading twice yields the same ids: no duplicate notifications.
    expect(buildFinancialActivity({ refunds: [row({})], unpaid: [], sales: [facts], limit: 10 })[0].id).toBe(items[0].id)
  })

  it('parcial, pendiente, rechazada y cancelación sin cobro', () => {
    const partialFacts = { ...facts, originalMinor: 300000n, refunds: [done(100000n, at(4))] }
    const items = buildFinancialActivity({
      refunds: [row({}), row({ id: 'r2', status: 'PENDING_EXTERNAL', confirmedAt: null, requestedAt: at(5) }),
        row({ id: 'r3', status: 'CANCELLED', confirmedAt: null, cancelledAt: at(6), cancelReason: 'Proveedor rechazó' })],
      unpaid: [{ id: 'c9', saleReference: 'T-9', reason: 'No llegó', requestedBy: 'u2', occurredAt: at(7) }],
      sales: [partialFacts], limit: 10
    })

    expect(items.map(i => [i.kind, i.scope])).toEqual([
      ['ORDER_CANCELLED_UNPAID', null], ['REFUND_REJECTED', null], ['REFUND_PENDING', null], ['REFUND_COMPLETED', 'PARTIAL']
    ])
    expect(items.find(i => i.kind === 'REFUND_REJECTED')?.reason).toBe('Proveedor rechazó')
  })
})

describe('correcciones de contenido en los indicadores', () => {
  // Vendida el día 1 por 500; corregida el día 2 a 400 (devolución interna de 500 y venta nueva).
  const replaced = sale(50000n, [{ ...done(50000n, at(4, T1)), id: 'int-1' }])
  const result = sale(40000n, [], { createdAt: at(4, T1) })
  const correction = { saleId: replaced.saleId, amountMinor: 50000n, newMinor: 40000n }
  const correctionRefundIds = new Set(['int-1'])
  const run = (cohort: SaleFacts[], corrections: typeof correction[], cutoff = at(48, T1)) =>
    computeSalesIndicators({ cohort, corrections, correctionRefundIds, periodRefunds: [], movements: [], cutoff })

  it('corregida otro día: las efectivas y el neto siguen la regla del bruto y los días suman el periodo', () => {
    const first = run([replaced], []); const second = run([result], [correction]); const both = run([replaced, result], [correction])

    expect(first).toMatchObject({ grossSalesCount: 1, effectiveSalesCount: 1, effectiveNetAmountMinor: 50000n, averageTicketMinor: 50000n, fullyRefundedSalesCount: 0 })
    expect(second).toMatchObject({ grossSalesCount: 0, effectiveSalesCount: 0, effectiveNetAmountMinor: -10000n, averageTicketMinor: 40000n })
    expect(both).toMatchObject({ grossSalesCount: 1, effectiveSalesCount: 1, effectiveNetAmountMinor: 40000n, averageTicketMinor: 40000n })
    expect(first.effectiveNetAmountMinor + second.effectiveNetAmountMinor).toBe(both.effectiveNetAmountMinor)
  })

  it('el ticket del día no se distorsiona por corregir una venta de otro día', () => {
    const other = sale(100000n, [], { createdAt: at(5, T1) })

    expect(run([result, other], [correction])).toMatchObject({ effectiveSalesCount: 1, averageTicketMinor: 70000n })
  })

  it('una devolución del cliente sobre la versión corregida sí la saca de las efectivas', () => {
    const returned = { ...result, refunds: [{ ...done(40000n, at(5, T1)), id: 'cust-1' }] }

    expect(run([replaced, returned], [correction])).toMatchObject({ effectiveSalesCount: 0, effectiveNetAmountMinor: 0n, fullyRefundedSalesCount: 1 })
  })
})
