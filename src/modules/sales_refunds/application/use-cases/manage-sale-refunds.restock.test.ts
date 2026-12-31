/** @jest-environment node */
import type {
 RefundSaleSnapshot, RefundWork, RestockBlock, RestockUnit, SaleRefundsRepository, SoldRefundLine,StoredRefund
} from '../../domain/repositories/sale-refunds.repository'
import { ManageSaleRefundsUseCase } from './manage-sale-refunds.usecase'

/** Líneas no reintegrables (catálogo de otro comercio, eliminado o sin control de inventario): diagnóstico y preview. */
const line = (lineId: string, extras: string[] = []): SoldRefundLine => ({ lineId, soldProductId: `p-${lineId}`, productName: `Producto ${lineId}`,
  catalogProductId: `c-${lineId}`, soldQuantity: 2, grossMinor: 200000n, extras: extras.map(catalogExtraId => ({ catalogExtraId, soldQuantity: 2 })), tax: null })
const sale = (lines: SoldRefundLine[]): RefundSaleSnapshot => {
  const net = lines.reduce((s, l) => s + l.grossMinor, 0n)

  return { id: 'sale-1', reference: 'REF-1', grossMinor: net, netMinor: net, taxEngineVersion: null, lines,
    payment: { id: 'pay-1', saleId: 'sale-1', sessionId: 's0', payId: 'CARD', name: 'CARD', paymentKind: 'CARD',
      amountAppliedMinor: net, settlementAmountMinor: net, policySnapshot: '{}' } }
}
const pending = (dispositions: Record<string, 'RESTOCK' | 'NO_STOCK'>): StoredRefund => ({
  id: 'r1', idStore: 'store', saleId: 'sale-1', originalPaymentId: 'pay-1', saleReference: 'REF-1', cashSessionId: null, scope: 'SELECTED',
  status: 'PENDING_EXTERNAL', amountMinor: '0', reason: 'x', requestedBy: 'u1', requestedAt: '2026-12-01T00:00:00.000Z', idempotencyKey: 'k1',
  requestHash: 'h', confirmedBy: null, confirmedAt: null, paymentId: null, externalReference: null, cancelReason: null, cancelledBy: null, cancelledAt: null,
  items: Object.entries(dispositions).map(([id, disposition]) => ({ id: `i-${id}`, idStore: 'store', refundId: 'r1', shoppingCartId: id, quantity: 1, amountMinor: '0', disposition }))
})

function harness(snapshot: RefundSaleSnapshot, blocks: RestockBlock[], stored: StoredRefund[] = []) {
  const restored: string[] = []
  const asked: RestockUnit[][] = []
  const work = {
    lockSale: async () => undefined,
    findByKey: async () => null,
    loadSale: async () => snapshot,
    listSaleRefunds: async () => stored,
    getRefund: async (id: string) => stored.find(r => r.id === id) ?? null,
    loadDecision: async () => null,
    settleExternal: async () => 'payment-1',
    lockInventory: async () => undefined,
    restockBlocks: async (units: readonly RestockUnit[]) => { asked.push([...units])

 return blocks.filter(b => units.some(u => u.kind === b.kind && u.id === b.id)) },
    restoreStock: async (_r: unknown, sold: SoldRefundLine) => { restored.push(sold.lineId) },
    markCompleted: async (id: string) => { stored.find(r => r.id === id)!.status = 'COMPLETED' },
    markCatalogChanged: () => undefined
  } as unknown as RefundWork
  const repo: SaleRefundsRepository = { idStore: 'store', transaction: async fn => fn(work), read: async fn => fn(work) }

  return { useCase: new ManageSaleRefundsUseCase(repo, { id: 'u2', storeId: 'store' }), restored, asked, stored }
}
const confirm = (useCase: ManageSaleRefundsUseCase) =>
  useCase.confirmExternal({ refundId: 'r1', externalReference: 'EXT-1', externallyVerified: true, idempotencyKey: 'c1' })

describe('reintegro a inventario de catálogo no disponible', () => {
  it('reporta en un solo error todas las líneas no reintegrables, con su motivo, y no reintegra ninguna', async () => {
    const h = harness(sale([line('a'), line('b'), line('c')]),
      [{ kind: 'PRODUCT', id: 'c-b', reason: 'OTHER_STORE' }, { kind: 'PRODUCT', id: 'c-c', reason: 'MISSING' }],
      [pending({ a: 'RESTOCK', b: 'RESTOCK', c: 'RESTOCK' })])
    const error = await confirm(h.useCase).catch(e => e)

    expect(error).toMatchObject({ code: 'REFUND_STOCK_MISSING' })
    expect(error.message).toBe('El producto «Producto b» no está en el inventario de este comercio (pertenece a otro comercio). '
      + 'El producto «Producto c» no está en el inventario de este comercio (fue eliminado). Elige «Sin reintegrar» para esas líneas o corrige el catálogo.')
    expect(error.details).toEqual({ lines: [
      { shoppingCartId: 'b', productName: 'Producto b', catalogProductId: 'c-b', reason: 'OTHER_STORE' },
      { shoppingCartId: 'c', productName: 'Producto c', catalogProductId: 'c-c', reason: 'MISSING' }
    ] })
    expect(h.restored).toEqual([])
    expect(h.stored[0].status).toBe('PENDING_EXTERNAL')
  })

  it('sin control de inventario: REFUND_STOCK_UNMANAGED con la línea y motivo UNMANAGED', async () => {
    const h = harness(sale([line('a'), line('b')]), [{ kind: 'PRODUCT', id: 'c-a', reason: 'UNMANAGED' }], [pending({ a: 'RESTOCK', b: 'RESTOCK' })])
    const error = await confirm(h.useCase).catch(e => e)

    expect(error).toMatchObject({ code: 'REFUND_STOCK_UNMANAGED',
      details: { lines: [{ shoppingCartId: 'a', productName: 'Producto a', catalogProductId: 'c-a', reason: 'UNMANAGED' }] } })
    expect(error.message).toContain('Elige «Sin reintegrar» para esa línea')
    expect(h.restored).toEqual([])
  })

  it('la línea no reintegrable con NO_STOCK no impide la devolución ni se consulta', async () => {
    const h = harness(sale([line('a'), line('b')]), [{ kind: 'PRODUCT', id: 'c-b', reason: 'OTHER_STORE' }], [pending({ a: 'RESTOCK', b: 'NO_STOCK' })])

    await expect(confirm(h.useCase)).resolves.toMatchObject({ status: 'COMPLETED' })
    expect(h.restored).toEqual(['a'])
    expect(h.asked).toEqual([[{ kind: 'PRODUCT', id: 'c-a' }]])
  })

  it('un complemento sin unidades a reintegrar no bloquea; con unidades sí', async () => {
    // Venta de 2 con 1 complemento: devolver 1 unidad no reintegra el complemento (piso acumulado), la segunda sí.
    const lone = (): SoldRefundLine => ({ ...line('a'), extras: [{ catalogExtraId: 'ex-1', soldQuantity: 1 }] })
    const block: RestockBlock[] = [{ kind: 'EXTRA', id: 'ex-1', reason: 'OTHER_STORE' }]
    const first = harness(sale([lone()]), block, [pending({ a: 'RESTOCK' })])

    await expect(confirm(first.useCase)).resolves.toMatchObject({ status: 'COMPLETED' })
    expect(first.restored).toEqual(['a'])
    const done = { ...pending({ a: 'NO_STOCK' }), id: 'r0', status: 'COMPLETED' as const, items: [{ ...pending({ a: 'NO_STOCK' }).items[0], refundId: 'r0' }] }
    const error = await confirm(harness(sale([lone()]), block, [done, pending({ a: 'RESTOCK' })]).useCase).catch(e => e)

    expect(error).toMatchObject({ code: 'REFUND_STOCK_MISSING',
      details: { lines: [{ shoppingCartId: 'a', catalogProductId: 'c-a', catalogExtraId: 'ex-1', reason: 'OTHER_STORE' }] } })
    expect(error.message).toContain('Un complemento de «Producto a»')
  })

  it('un complemento sin control de inventario no impide reintegrar su producto; si es el producto, sí', async () => {
    const extra: RestockBlock = { kind: 'EXTRA', id: 'ex-1', reason: 'UNMANAGED' }
    const h = harness(sale([line('a', ['ex-1'])]), [extra], [pending({ a: 'RESTOCK' })])

    expect((await h.useCase.preview('REF-1')).lines[0].restockBlockedReason).toBeNull()
    await expect(confirm(h.useCase)).resolves.toMatchObject({ status: 'COMPLETED' })
    expect(h.restored).toEqual(['a'])
    const blocked = harness(sale([line('a', ['ex-1'])]), [extra, { kind: 'PRODUCT', id: 'c-a', reason: 'UNMANAGED' }], [pending({ a: 'RESTOCK' })])

    await expect(confirm(blocked.useCase)).rejects.toMatchObject({ code: 'REFUND_STOCK_UNMANAGED',
      details: { lines: [{ shoppingCartId: 'a', productName: 'Producto a', catalogProductId: 'c-a', reason: 'UNMANAGED' }] } })
  })

  it('producto sin control con complemento controlado: devolver una parte coincide con lo que ofrece la vista previa', async () => {
    // Venta de 2 con 1 complemento controlado: devolver 1 aún no reintegra el complemento, pero la línea sí es reintegrable.
    const lone: SoldRefundLine = { ...line('a'), extras: [{ catalogExtraId: 'ex-1', soldQuantity: 1 }] }
    const h = harness(sale([lone]), [{ kind: 'PRODUCT', id: 'c-a', reason: 'UNMANAGED' }], [pending({ a: 'RESTOCK' })])

    expect((await h.useCase.preview('REF-1')).lines[0].restockBlockedReason).toBeNull()
    await expect(confirm(h.useCase)).resolves.toMatchObject({ status: 'COMPLETED' })
    expect(h.restored).toEqual(['a'])
  })
})

describe('preview: restockBlockedReason', () => {
  it('marca la línea sin bloquearla: STOCK_MISSING (otro comercio, eliminado o complemento) y STOCK_UNMANAGED', async () => {
    const h = harness(sale([line('a'), line('b'), line('c'), line('d', ['ex-d'])]), [
      { kind: 'PRODUCT', id: 'c-b', reason: 'OTHER_STORE' }, { kind: 'PRODUCT', id: 'c-c', reason: 'UNMANAGED' }, { kind: 'EXTRA', id: 'ex-d', reason: 'MISSING' }
    ])
    const lines = (await h.useCase.preview('REF-1')).lines

    expect(lines.map(l => [l.shoppingCartId, l.restockBlockedReason, l.blockedReason, l.remainingQuantity])).toEqual([
      ['a', null, null, 2], ['b', 'STOCK_MISSING', null, 2], ['c', 'STOCK_UNMANAGED', null, 2], ['d', 'STOCK_MISSING', null, 2]
    ])
  })
})

/** D7: la venta bloquea productos y luego la caja; la devolución debe seguir el mismo orden (si no, 40P01 en PostgreSQL). */
describe('orden de bloqueo: inventario antes que caja o pago', () => {
  function ordered(snapshot: RefundSaleSnapshot, stored: StoredRefund[] = []) {
    const calls: string[] = []
    const inserted: StoredRefund[] = []
    const work = {
      lockSale: async () => undefined,
      findByKey: async () => null,
      loadSale: async () => snapshot,
      listSaleRefunds: async () => stored,
      insertRefund: async (refund: StoredRefund, items: StoredRefund['items']) => { inserted.push({ ...refund, items }) },
      getRefund: async (id: string) => [...stored, ...inserted].find(r => r.id === id) ?? null,
      loadDecision: async () => null,
      settleCash: async (_r: unknown, _p: unknown, _a: unknown, physicalOf: (unit: bigint) => bigint) => { physicalOf(1n); calls.push('settleCash')

 return 'payment-1' },
      settleExternal: async () => { calls.push('settleExternal')

 return 'payment-1' },
      lockInventory: async () => { calls.push('lockInventory') },
      restockBlocks: async () => [],
      restoreStock: async () => { calls.push('restoreStock') },
      markCompleted: async (id: string) => { const r = [...stored, ...inserted].find(x => x.id === id)

 if (r) r.status = 'COMPLETED' },
      markCatalogChanged: () => undefined
    } as unknown as RefundWork
    const repo: SaleRefundsRepository = { idStore: 'store', transaction: async fn => fn(work), read: async fn => fn(work) }

    return { useCase: new ManageSaleRefundsUseCase(repo, { id: 'u2', storeId: 'store' }), calls }
  }
  const cashSale = (): RefundSaleSnapshot => {
    const base = sale([line('a')])

    return { ...base, payment: { ...base.payment, payId: 'CASH', name: 'CASH', paymentKind: 'CASH' } }
  }

  it('request en efectivo: lockInventory antes de settleCash (lockSession)', async () => {
    const h = ordered(cashSale())

    await h.useCase.request({ saleReference: 'REF-1', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK', reason: 'x',
      idempotencyKey: 'k-cash', cashSessionId: 's1' } as never)
    expect(h.calls).toEqual(['lockInventory', 'settleCash', 'restoreStock'])
  })

  it('confirmExternal: lockInventory antes de settleExternal', async () => {
    const h = ordered(sale([line('a')]), [pending({ a: 'RESTOCK' })])

    await confirm(h.useCase)
    expect(h.calls).toEqual(['lockInventory', 'settleExternal', 'restoreStock'])
  })
})

/** D8: preview expone la devolución externa pendiente que bloquea toda la venta (misma regla que REFUND_PENDING_EXISTS). */
describe('preview: pendingRefundId', () => {
  it('con una devolución PENDING_EXTERNAL parcial: pendingRefundId aunque queden unidades', async () => {
    const h = harness(sale([line('a'), line('b')]), [], [{ ...pending({ a: 'NO_STOCK' }), items: [{ ...pending({ a: 'NO_STOCK' }).items[0], quantity: 1 }] }])
    const preview = await h.useCase.preview('REF-1')

    expect(preview.pendingRefundId).toBe('r1')
    expect(preview.lines.map(l => l.blockedReason)).toEqual([null, null])
  })

  it('sin pendientes (solo COMPLETED): pendingRefundId null', async () => {
    const done = { ...pending({ a: 'NO_STOCK' }), status: 'COMPLETED' as const }

    expect((await harness(sale([line('a')]), [], [done]).useCase.preview('REF-1')).pendingRefundId).toBeNull()
  })

  it('request rechaza con REFUND_PENDING_EXISTS el mismo caso que preview marca', async () => {
    const h = harness(sale([line('a'), line('b')]), [], [pending({ a: 'NO_STOCK' })])

    expect((await h.useCase.preview('REF-1')).pendingRefundId).toBe('r1')
    const error = await h.useCase.request({ saleReference: 'REF-1', scope: 'SELECTED', items: [{ shoppingCartId: 'b', quantity: 1, disposition: 'NO_STOCK' }],
      reason: 'x', idempotencyKey: 'k-otra' } as never).catch(e => e)

    expect(error).toMatchObject({ code: 'REFUND_PENDING_EXISTS' })
  })
})
