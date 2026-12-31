/** @jest-environment node */
import { normalizeDraft } from '../../../accounting/domain/journal'
import { refundEntry, type TaxFacts } from '../../../accounting/domain/posting-rules'
import type { SaleRefund, SaleRefundItem } from '../../domain/refund.entity'
import { refundTaxDelta } from '../../domain/refund-math'
import type {
 RefundSaleSnapshot, RefundWork, SaleRefundsRepository, SoldRefundLine,StoredRefund
} from '../../domain/repositories/sale-refunds.repository'
import { ManageSaleRefundsUseCase } from './manage-sale-refunds.usecase'

const line = (lineId: string, soldQuantity: number, grossMinor: bigint, tax: SoldRefundLine['tax'] = null): SoldRefundLine =>
  ({ lineId, soldProductId: `p-${lineId}`, productName: lineId, catalogProductId: `c-${lineId}`, soldQuantity, grossMinor, extras: [], tax })
const iva = (baseMinor: bigint, taxMinor: bigint, included = true) => ({ taxCode: 'IVA_19', rate: '19', included, baseMinor, taxMinor })
const sale = (lines: SoldRefundLine[], netMinor: bigint, taxEngineVersion: number | null = 1): RefundSaleSnapshot => ({
  id: 'sale-1', reference: 'REF-1', grossMinor: lines.reduce((s, l) => s + l.grossMinor, 0n), netMinor, taxEngineVersion, lines,
  payment: { id: 'pay-1', saleId: 'sale-1', sessionId: 's1', payId: 'card', name: 'Tarjeta', paymentKind: 'CARD',
    amountAppliedMinor: netMinor, settlementAmountMinor: netMinor, policySnapshot: '{}' }
})

/** Repositorio en memoria: pago con tarjeta → la devolución queda PENDING_EXTERNAL (sin efectivo ni stock). */
function harness (snapshot: RefundSaleSnapshot) {
  const stored: StoredRefund[] = []
  const work = {
    lockSale: async () => undefined,
    restockBlocks: async () => [],
    findByKey: async (key: string) => stored.find(r => r.idempotencyKey === key) ?? null,
    loadSale: async () => snapshot,
    listSaleRefunds: async () => stored,
    insertRefund: async (refund: SaleRefund, items: SaleRefundItem[]) => { stored.push({ ...refund, items }) },
    getRefund: async (id: string) => stored.find(r => r.id === id) ?? null
  } as unknown as RefundWork
  const repo: SaleRefundsRepository = { idStore: 'store', transaction: async fn => fn(work), read: async fn => fn(work) }
  const useCase = new ManageSaleRefundsUseCase(repo, { id: 'u1', storeId: 'store' })
  let n = 0
  const request = (over: Record<string, unknown>) => useCase.request({ saleReference: 'REF-1', reason: 'cliente', idempotencyKey: `k${++n}`,
    scope: 'SELECTED', ...over } as never)

  return { stored, request, useCase }
}
const taxFacts = (refund: StoredRefund): TaxFacts => ({ engineVersion: refund.taxEngineVersion ?? null,
  lines: refund.items.filter(i => i.taxCode != null && i.taxAmountMinor != null).map(i => ({ taxCode: i.taxCode!, taxMinor: BigInt(i.taxAmountMinor!) })) })
const book = (refund: StoredRefund) => Object.fromEntries(normalizeDraft(refundEntry({ id: `rp-${refund.id}`, saleId: 'sale-1', sessionId: 's1',
  paymentKind: 'CARD', direction: 'REFUND', amountAppliedMinor: refund.amountMinor, settlementAmountMinor: refund.amountMinor,
  roundingDeltaMinor: '0', actorId: 'u1', confirmedAt: '2026-11-30T15:00:00.000Z' }, taxFacts(refund))).lines.map(l => [l.concept, l.debitMinor - l.creditMinor]))

describe('refundTaxDelta (TAX-2.5)', () => {
  it('telescópico: las devoluciones parciales suman exactamente el impuesto de la línea', () => {
    // 3 unidades: neto 10.000,00 con IVA 1.597,00 (cifras sin división exacta).
    const deltas = [0, 1, 2].map(prev => refundTaxDelta(1000000n, 159700n, 3, prev, 1))

    expect(deltas).toEqual([53233n, 53233n, 53234n])
    expect(deltas.reduce((a, b) => a + b)).toBe(159700n)
  })

  it('sigue el importe devuelto acumulado (no las unidades): el impuesto nunca supera lo devuelto en un paso', () => {
    // Neto 0,10 con impuesto 0,09 en 3 unidades: importes 3,3,4 → impuesto 2,3,4 (base 1,0,0).
    const taxes = [0, 1, 2].map(prev => refundTaxDelta(10n, 9n, 3, prev, 1))

    expect(taxes).toEqual([2n, 3n, 4n])
  })

  it('RT-03-07: PER_UNIT se devuelve por unidad (3 bolsas, neto 299 con descuento de 1, INC 219) → 73 cada una', () => {
    expect([0, 1, 2].map(prev => refundTaxDelta(29900n, 21900n, 3, prev, 1, true))).toEqual([7300n, 7300n, 7300n])
    expect(refundTaxDelta(29900n, 21900n, 3, 0, 2, true)).toBe(14600n)
    // Proporcional (PERCENT) conserva el reparto por neto: 72,99 en la primera unidad.
    expect(refundTaxDelta(29900n, 21900n, 3, 0, 1)).toBe(7299n)
  })
  it('guard: impuesto negativo o mayor que el neto de la línea', () => {
    expect(() => refundTaxDelta(100n, 101n, 1, 0, 1)).toThrow(expect.objectContaining({ code: 'REFUND_TAX_SPLIT' }))
    expect(() => refundTaxDelta(100n, -1n, 1, 0, 1)).toThrow(expect.objectContaining({ code: 'REFUND_TAX_SPLIT' }))
  })
})

describe('devoluciones con snapshot fiscal (TAX-2.5)', () => {
  it('parcial 1 de 3 (IVA incluido) y luego el resto: base + impuesto cuadran con lo devuelto', async () => {
    // 3 × 3.333,33 = 9.999,99 incluido; base 8.403,35 / IVA 1.596,64.
    const h = harness(sale([line('a', 3, 999999n, iva(840335n, 159664n))], 999999n))
    const first = await h.request({ items: [{ shoppingCartId: 'a', quantity: 1, disposition: 'RESTOCK' }] })

    expect(first).toMatchObject({ amountMinor: '333333', taxEngineVersion: 1 })
    expect(first.items[0]).toMatchObject({ taxCode: 'IVA_19', taxRate: '19', taxBaseMinor: '280112', taxAmountMinor: '53221' })
    expect(book(first)).toEqual({ SALES_RETURNS: 280112n, TAX_PAYABLE_VAT: 53221n, COLLECTION_CARD: -333333n })
    h.stored[0].status = 'COMPLETED'
    const rest = await h.request({ scope: 'FULL_REMAINING' })
    const items = [first, rest].flatMap(r => r.items)

    expect(items.reduce((s, i) => s + BigInt(i.taxAmountMinor!), 0n)).toBe(159664n)
    expect(items.reduce((s, i) => s + BigInt(i.taxBaseMinor!) + BigInt(i.taxAmountMinor!), 0n)).toBe(999999n)
  })

  it('cancelación total (FULL_REMAINING) de una mezcla: revierte todo el impuesto por familia', async () => {
    const h = harness(sale([
      line('a', 1, 1190000n, iva(1000000n, 190000n)),
      line('b', 2, 2160000n, { taxCode: 'INC_8', rate: '8', included: true, baseMinor: 2000000n, taxMinor: 160000n }),
      line('c', 1, 468000n, { taxCode: 'IVA_EXCLUIDO', rate: '0', included: true, baseMinor: 468000n, taxMinor: 0n }),
      line('d', 1, 0n, iva(0n, 0n)) // cortesía
    ], 3818000n))
    const all = await h.request({ scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK' })

    expect(all.amountMinor).toBe('3818000')
    expect(book(all)).toEqual({ SALES_RETURNS: 3468000n, TAX_PAYABLE_VAT: 190000n, TAX_PAYABLE_INC: 160000n, COLLECTION_CARD: -3818000n })
  })

  it('IVA excluido: el cliente recupera lo que pagó por la línea, impuesto incluido (y no el de otra línea)', async () => {
    // a: 10.000 + IVA 1.900 excluido; b: 5.000 sin impuesto. Cobro 16.900 > bruto 15.000.
    const h = harness(sale([line('a', 1, 1000000n, iva(1000000n, 190000n, false)), line('b', 1, 500000n)], 1690000n))
    const preview = await h.useCase.preview('REF-1')

    expect(preview.lines.map(l => l.allocatedMinor)).toEqual(['1190000', '500000'])
    const onlyB = await h.request({ items: [{ shoppingCartId: 'b', quantity: 1, disposition: 'RESTOCK' }] })

    expect(onlyB).toMatchObject({ amountMinor: '500000' })
    expect(onlyB.items[0]).toMatchObject({ taxCode: null, taxBaseMinor: null, taxAmountMinor: null })
    h.stored[0].status = 'COMPLETED'
    const onlyA = await h.request({ items: [{ shoppingCartId: 'a', quantity: 1, disposition: 'RESTOCK' }] })

    expect(onlyA.items[0]).toMatchObject({ amountMinor: '1190000', taxBaseMinor: '1000000', taxAmountMinor: '190000' })
    expect(book(onlyA)).toEqual({ SALES_RETURNS: 1000000n, TAX_PAYABLE_VAT: 190000n, COLLECTION_CARD: -1190000n })
  })

  it('H6: con extras en cortesía el reparto usa el neto persistido de la línea, no el bruto', async () => {
    // a: bruto 19.000 (extras en cortesía) cobrado 10.000; b: bruto 1.000 cobrado 10.000 (IVA 19% incluido).
    // Por bruto, b recibiría 1.000 < su IVA 1.596,64 y la devolución quedaría bloqueada.
    const h = harness(sale([line('a', 1, 1900000n, iva(840336n, 159664n)), line('b', 1, 100000n, iva(840336n, 159664n))], 2000000n))
    const preview = await h.useCase.preview('REF-1')

    expect(preview.lines.map(l => l.allocatedMinor)).toEqual(['1000000', '1000000'])
    const onlyB = await h.request({ items: [{ shoppingCartId: 'b', quantity: 1, disposition: 'RESTOCK' }] })

    expect(onlyB.items[0]).toMatchObject({ amountMinor: '1000000', taxBaseMinor: '840336', taxAmountMinor: '159664' })
    expect(book(onlyB)).toEqual({ SALES_RETURNS: 840336n, TAX_PAYABLE_VAT: 159664n, COLLECTION_CARD: -1000000n })
  })

  it('H6: neto de la venta distinto del snapshot de sus líneas → rechazo explícito (requiere conciliación)', async () => {
    const h = harness(sale([line('a', 1, 1000000n, iva(840336n, 159664n))], 900000n))

    await expect(h.useCase.preview('REF-1')).rejects.toMatchObject({ code: 'REFUND_FINANCIAL_MISMATCH' })
  })

  it('H12b: 3 devoluciones de 1/3 con impuesto impar: redondeo acumulado exacto', () => {
    const steps = [0, 1, 2].map(prev => refundTaxDelta(1000n, 7n, 3, prev, 1))

    expect(steps).toEqual([2n, 2n, 3n])
    expect(steps.reduce((a, b) => a + b, 0n)).toBe(7n)
  })

  it('venta antigua (sin versión): sin reparto ni columnas nuevas; asiento = regla actual', async () => {
    const h = harness(sale([line('a', 3, 999999n, iva(840335n, 159664n))], 999999n, null))
    const refund = await h.request({ items: [{ shoppingCartId: 'a', quantity: 1, disposition: 'RESTOCK' }] })

    expect(refund.amountMinor).toBe('333333')
    expect('taxEngineVersion' in refund).toBe(false)
    expect(Object.keys(refund.items[0]).sort()).toEqual(['amountMinor', 'disposition', 'id', 'idStore', 'quantity', 'refundId', 'shoppingCartId'])
    expect(book(refund)).toEqual({ SALES_RETURNS: 333333n, COLLECTION_CARD: -333333n })
  })
})

describe('conciliación del bruto antes de devolver', () => {
  it('un descuadre entre la cabecera y las líneas informa los importes y las líneas, no solo el mensaje', async () => {
    const lines = [line('a', 5, 19700000n), line('b', 7, 16499n)]
    const snapshot = { ...sale(lines, 19716499n), grossMinor: 19716499n + 1700000n }
    const { useCase } = harness(snapshot)
    const error = await useCase.preview('REF-1').catch(e => e)

    expect(error).toMatchObject({ code: 'REFUND_FINANCIAL_MISMATCH' })
    expect(error.details).toMatchObject({ reference: 'REF-1', headerGrossMinor: '21416499', linesGrossMinor: '19716499', differenceMinor: '1700000' })
    expect(error.details.lines).toEqual([
      { lineId: 'a', soldQuantity: 5, grossMinor: '19700000', extras: 0 },
      { lineId: 'b', soldQuantity: 7, grossMinor: '16499', extras: 0 }
    ])
  })

  it('una venta cuadrada se previsualiza sin error', async () => {
    const { useCase } = harness(sale([line('a', 5, 19700000n), line('b', 7, 16499n)], 19716499n))

    await expect(useCase.preview('REF-1')).resolves.toBeDefined()
  })
})

describe('desglose fiscal de lo que se devuelve (presentación)', () => {
  it('preview informa el impuesto de lo que aún se puede devolver y baja al devolver; base + impuesto = importe', async () => {
    const h = harness(sale([line('a', 3, 999999n, iva(840335n, 159664n))], 999999n))
    const before = await h.useCase.preview('REF-1')

    expect(before.remainingTaxes).toEqual([{ taxCode: 'IVA_19', rate: '19', baseMinor: '840335', taxMinor: '159664' }])
    expect(BigInt(before.remainingTaxes[0].baseMinor) + BigInt(before.remainingTaxes[0].taxMinor)).toBe(BigInt(before.remainingRefundableMinor))

    const first = await h.request({ items: [{ shoppingCartId: 'a', quantity: 1, disposition: 'RESTOCK' }] })

    h.stored[0].status = 'COMPLETED'
    const after = await h.useCase.preview('REF-1')
    const returnedTax = BigInt(first.items[0].taxAmountMinor!)

    expect(BigInt(after.remainingTaxes[0].taxMinor) + returnedTax).toBe(159664n)
    expect(BigInt(after.remainingTaxes[0].baseMinor) + BigInt(after.remainingTaxes[0].taxMinor)).toBe(BigInt(after.remainingRefundableMinor))
  })

  it('venta agotada: sin impuesto restante', async () => {
    const h = harness(sale([line('a', 1, 11900n, iva(10000n, 1900n))], 11900n))

    await h.request({ scope: 'FULL_REMAINING' })
    h.stored[0].status = 'COMPLETED'
    expect((await h.useCase.preview('REF-1')).remainingTaxes).toEqual([])
  })

  it('venta antigua (sin versión fiscal): el desglose queda vacío, nunca inventado', async () => {
    const h = harness(sale([line('a', 1, 11900n, null)], 11900n, null))

    expect((await h.useCase.preview('REF-1')).remainingTaxes).toEqual([])
  })

  it('agrupa por tarifa: IVA 19% e INC 8% en la misma venta', async () => {
    const inc = { taxCode: 'INC_8', rate: '8', included: true, baseMinor: 10000n, taxMinor: 800n }
    const h = harness(sale([line('a', 1, 11900n, iva(10000n, 1900n)), line('b', 1, 10800n, inc)], 22700n))
    const taxes = (await h.useCase.preview('REF-1')).remainingTaxes

    expect(taxes.map(t => [t.taxCode, t.taxMinor])).toEqual([['IVA_19', '1900'], ['INC_8', '800']])
  })

  it('quote (tarjeta o transferencia): importe y desglose de la selección, sin escribir nada', async () => {
    const h = harness(sale([line('a', 3, 999999n, iva(840335n, 159664n))], 999999n))
    const quote = await h.useCase.quote({ saleReference: 'REF-1', scope: 'SELECTED', items: [{ shoppingCartId: 'a', quantity: 1, disposition: 'RESTOCK' }] } as never)

    expect(quote).toEqual({ amountMinor: '333333', taxes: [{ taxCode: 'IVA_19', rate: '19', baseMinor: '280112', taxMinor: '53221' }] })
    expect(h.stored).toHaveLength(0)
    // Lo cotizado es exactamente lo que registra la solicitud.
    const refund = await h.request({ items: [{ shoppingCartId: 'a', quantity: 1, disposition: 'RESTOCK' }] })

    expect(refund.items[0]).toMatchObject({ amountMinor: quote.amountMinor, taxBaseMinor: quote.taxes[0].baseMinor, taxAmountMinor: quote.taxes[0].taxMinor })
  })
})
