/** @jest-environment node */
import type { SaleRefund, SaleRefundItem } from '../../domain/refund.entity'
import {
 assertRefundCash,refundCashIneligibility, revealRefundCashBalance
} from '../../domain/refund-cash-eligibility'
import type {
 RefundCashSessionInfo, RefundSaleSnapshot, RefundWork, SaleRefundsRepository, SoldRefundLine,StoredRefund
} from '../../domain/repositories/sale-refunds.repository'
import { ManageSaleRefundsUseCase } from './manage-sale-refunds.usecase'

const line = (lineId: string, soldQuantity: number, grossMinor: bigint): SoldRefundLine =>
  ({ lineId, soldProductId: `p-${lineId}`, productName: lineId, catalogProductId: `c-${lineId}`, soldQuantity, grossMinor, extras: [], tax: null })
const sale = (lines: SoldRefundLine[], kind: 'CASH' | 'CARD'): RefundSaleSnapshot => {
  const net = lines.reduce((s, l) => s + l.grossMinor, 0n)

  return { id: 'sale-1', reference: 'REF-1', grossMinor: net, netMinor: net, taxEngineVersion: null, lines,
    payment: { id: 'pay-1', saleId: 'sale-1', sessionId: 's0', payId: kind, name: kind, paymentKind: kind,
      amountAppliedMinor: net, settlementAmountMinor: net, policySnapshot: '{}' } }
}
const session = (over: Partial<RefundCashSessionInfo>): RefundCashSessionInfo => ({ id: 's1', registerId: 'r1', registerName: 'Caja 1',
  status: 'OPEN', openedBy: 'u1', expectedBalanceMinor: 10000000n, unitMinor: 5000n, blindCountRequired: false, ...over })
const refund = (id: string, status: StoredRefund['status'], quantity: number, requestedBy = 'u1', disposition: SaleRefundItem['disposition'] = 'RESTOCK'): StoredRefund => ({
  id, idStore: 'store', saleId: 'sale-1', originalPaymentId: 'pay-1', saleReference: 'REF-1', cashSessionId: null, scope: 'SELECTED', status,
  amountMinor: '0', reason: 'x', requestedBy, requestedAt: '2026-12-01T00:00:00.000Z', idempotencyKey: `key-${id}`, requestHash: 'h',
  confirmedBy: null, confirmedAt: null, paymentId: null, externalReference: null, cancelReason: null, cancelledBy: null, cancelledAt: null,
  items: [{ id: `i-${id}`, idStore: 'store', refundId: id, shoppingCartId: 'a', quantity, amountMinor: '0', disposition }]
})

function harness(snapshot: RefundSaleSnapshot, stored: StoredRefund[] = [], sessions: RefundCashSessionInfo[] = [], actorId = 'u1') {
  const signals: string[] = []
  const work = {
    lockSale: async () => undefined,
    loadSale: async () => snapshot,
    listSaleRefunds: async () => stored,
    findByKey: async (key: string) => stored.find(r => r.idempotencyKey === key) ?? null,
    getRefund: async (id: string) => stored.find(r => r.id === id) ?? null,
    loadDecision: async () => null,
    settleExternal: async () => 'payment-1',
    restoreStock: async () => { signals.push('RESTORE') },
    lockInventory: async () => { signals.push('LOCK') },
    restockBlocks: async () => [],
    markCompleted: async (id: string) => { stored.find(r => r.id === id)!.status = 'COMPLETED' },
    listActiveCashSessions: async () => sessions,
    markCatalogChanged: () => { signals.push('CATALOG') },
    insertRefund: async (r: SaleRefund, items: SaleRefundItem[]) => { stored.push({ ...r, items }) }
  } as unknown as RefundWork
  const repo: SaleRefundsRepository = { idStore: 'store', transaction: async fn => fn(work), read: async fn => fn(work) }

  return { useCase: new ManageSaleRefundsUseCase(repo, { id: actorId, storeId: 'store' }), signals, stored }
}

describe('preview: devueltas, pendientes y bloqueo por línea', () => {
  it('COMPLETED cuenta como devuelta, PENDING como pendiente y CANCELLED no cuenta', async () => {
    const { useCase } = harness(sale([line('a', 5, 500000n)], 'CARD'),
      [refund('r1', 'COMPLETED', 2), refund('r2', 'PENDING_EXTERNAL', 1), refund('r3', 'CANCELLED', 2)])
    const [a] = (await useCase.preview('REF-1')).lines

    expect(a).toMatchObject({ returnedQuantity: 2, pendingQuantity: 1, alreadyReservedQuantity: 3, remainingQuantity: 2, blockedReason: null })
  })
  it('sin restantes y con pendiente → PENDING_REFUND; sin pendientes → NO_REMAINING', async () => {
    const pending = harness(sale([line('a', 3, 300000n)], 'CARD'), [refund('r1', 'COMPLETED', 2), refund('r2', 'PENDING_EXTERNAL', 1)])

    expect((await pending.useCase.preview('REF-1')).lines[0]).toMatchObject({ remainingQuantity: 0, blockedReason: 'PENDING_REFUND' })
    const done = harness(sale([line('a', 3, 300000n)], 'CARD'), [refund('r1', 'COMPLETED', 3), refund('r2', 'CANCELLED', 1)])

    expect((await done.useCase.preview('REF-1')).lines[0]).toMatchObject({ returnedQuantity: 3, pendingQuantity: 0, remainingQuantity: 0, blockedReason: 'NO_REMAINING' })
  })
})

describe('preview: importe que aún se puede devolver', () => {
  it('lo restante descuenta lo ya devuelto o pendiente, con la misma resta de acumulados que la solicitud', async () => {
    // 3 unidades, neto 1.000,00: 2 ya reservadas (1 devuelta, 1 pendiente) → queda 1 unidad = 333,34 (suelo acumulado).
    const { useCase } = harness(sale([line('a', 3, 100000n)], 'CARD'), [refund('r1', 'COMPLETED', 1), refund('r2', 'PENDING_EXTERNAL', 1)])
    const preview = await useCase.preview('REF-1')

    expect(preview.lines[0]).toMatchObject({ allocatedMinor: '100000', remainingMinor: '33334', remainingQuantity: 1 })
    expect(preview.remainingRefundableMinor).toBe('33334')
    // La base original no cambia: no es lo que queda.
    expect(preview.refundableMerchandiseMinor).toBe('100000')
  })
  it('una venta sin devoluciones ofrece todo; sin unidades restantes ofrece cero', async () => {
    const all = await harness(sale([line('a', 3, 100000n)], 'CARD')).useCase.preview('REF-1')

    expect(all.remainingRefundableMinor).toBe('100000')
    const none = await harness(sale([line('a', 3, 100000n)], 'CARD'), [refund('r1', 'COMPLETED', 3)]).useCase.preview('REF-1')

    expect(none.lines[0].remainingMinor).toBe('0')
    expect(none.remainingRefundableMinor).toBe('0')
  })
  it('lo restante coincide con lo que cobraría «todo lo restante»', async () => {
    const stored = [refund('r1', 'COMPLETED', 1)]
    const { useCase } = harness(sale([line('a', 3, 100000n)], 'CARD'), stored)
    const preview = await useCase.preview('REF-1')
    const request = await useCase.request({ saleReference: 'REF-1', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK', reason: 'x', idempotencyKey: 'k-restante', cashSessionId: null } as never)

    expect(request.amountMinor).toBe(preview.remainingRefundableMinor)
  })
})

describe('getRefundCashOptions', () => {
  const full = { saleReference: 'REF-1', scope: 'FULL_REMAINING' as const }

  it('caja propia suficiente: elegible con saldo y saldo resultante', async () => {
    const { useCase } = harness(sale([line('a', 1, 1000000n)], 'CASH'), [], [session({})])

    expect(await useCase.cashOptions(full, true)).toEqual([{ sessionId: 's1', registerId: 'r1', registerName: 'Caja 1', eligible: true, reason: null,
      cashMinor: '1000000', sufficient: true, expectedBalanceMinor: '10000000', balanceAfterMinor: '9000000' }])
  })
  it('caja propia insuficiente → INSUFFICIENT', async () => {
    const { useCase } = harness(sale([line('a', 1, 1000000n)], 'CASH'), [], [session({ expectedBalanceMinor: 999999n })])

    expect((await useCase.cashOptions(full, true))[0]).toMatchObject({ eligible: false, reason: 'INSUFFICIENT', sufficient: false, expectedBalanceMinor: '999999' })
  })
  it('caja ajena → NOT_OWNER sin saldo ni suficiencia', async () => {
    const { useCase } = harness(sale([line('a', 1, 1000000n)], 'CASH'), [], [session({ openedBy: 'otro' })])

    expect((await useCase.cashOptions(full, true))[0]).toMatchObject({ eligible: false, reason: 'NOT_OWNER', sufficient: null,
      expectedBalanceMinor: null, balanceAfterMinor: null, cashMinor: '1000000' })
  })
  it('caja en cierre → NOT_OPEN sin saldo', async () => {
    const { useCase } = harness(sale([line('a', 1, 1000000n)], 'CASH'), [], [session({ status: 'CLOSING' })])

    expect((await useCase.cashOptions(full, true))[0]).toMatchObject({ eligible: false, reason: 'NOT_OPEN', sufficient: null, expectedBalanceMinor: null })
  })
  it('no representable con la unidad de la caja → NOT_REPRESENTABLE', async () => {
    const { useCase } = harness(sale([line('a', 1, 1000001n)], 'CASH'), [], [session({})])

    expect((await useCase.cashOptions(full, true))[0]).toMatchObject({ eligible: false, reason: 'NOT_REPRESENTABLE', cashMinor: '1000001' })
  })
  it('conteo ciego oculta el saldo del propio operador pero informa si alcanza', async () => {
    const blind = session({ blindCountRequired: true })
    const { useCase } = harness(sale([line('a', 1, 1000000n)], 'CASH'), [], [blind])

    expect((await useCase.cashOptions(full, true))[0]).toMatchObject({ eligible: true, sufficient: true, expectedBalanceMinor: null, balanceAfterMinor: null })
    // Con el conteo ciego desactivado por configuración el saldo vuelve a verse.
    expect((await useCase.cashOptions(full, false))[0]).toMatchObject({ expectedBalanceMinor: '10000000' })
  })
  it('venta no cobrada en efectivo → REFUND_WRONG_METHOD', async () => {
    const { useCase } = harness(sale([line('a', 1, 1000000n)], 'CARD'), [], [session({})])

    await expect(useCase.cashOptions(full, true)).rejects.toMatchObject({ code: 'REFUND_WRONG_METHOD' })
  })
})

describe('regla única de caja (settleCash y opciones)', () => {
  const money = { amountMinor: 10000n, unitMinor: 5000n, expectedBalanceMinor: 10000n }

  it('precedencia y errores históricos', () => {
    expect(refundCashIneligibility({ status: 'OPEN', openedBy: 'u1' }, 'u1', money)).toBeNull()
    expect(() => assertRefundCash({ status: 'CLOSED', openedBy: 'otro' }, 'u1')).toThrow(expect.objectContaining({ code: 'SESSION_NOT_OPEN' }))
    expect(() => assertRefundCash({ status: 'OPEN', openedBy: 'otro' }, 'u1')).toThrow(expect.objectContaining({ code: 'REFUND_CASH_OPERATOR' }))
    expect(() => assertRefundCash({ status: 'OPEN', openedBy: 'u1' }, 'u1', { ...money, amountMinor: 10001n }))
      .toThrow(expect.objectContaining({ code: 'REFUND_CASH_NOT_REPRESENTABLE' }))
    expect(() => assertRefundCash({ status: 'OPEN', openedBy: 'u1' }, 'u1', { ...money, amountMinor: 15000n }))
      .toThrow(expect.objectContaining({ code: 'REFUND_CASH_INSUFFICIENT' }))
  })
  it('saldo visible solo al dueño fuera de conteo ciego', () => {
    expect([revealRefundCashBalance(true, false, true), revealRefundCashBalance(true, true, true),
      revealRefundCashBalance(true, true, false), revealRefundCashBalance(false, false, false)]).toEqual([true, false, true, false])
  })
})

describe('getSaleRefundByKey', () => {
  it('devuelve la de esa llave al que la pidió; null para otra llave u otro actor sin aprobar', async () => {
    const stored = [refund('r1', 'PENDING_EXTERNAL', 1, 'u1')]
    const own = harness(sale([line('a', 3, 300000n)], 'CARD'), stored)

    expect(await own.useCase.findByKey('key-r1', 'REF-1', false)).toMatchObject({ id: 'r1' })
    expect(await own.useCase.findByKey('key-otra', 'REF-1', false)).toBeNull()
    const other = harness(sale([line('a', 3, 300000n)], 'CARD'), stored, [], 'u2')

    expect(await other.useCase.findByKey('key-r1', 'REF-1', false)).toBeNull()
    expect(await other.useCase.findByKey('key-r1', 'REF-1', true)).toMatchObject({ id: 'r1' })
  })

  it('R2: la llave de otra venta no se revela (null)', async () => {
    const own = harness(sale([line('a', 3, 300000n)], 'CARD'), [refund('r1', 'PENDING_EXTERNAL', 1, 'u1')])

    expect(await own.useCase.findByKey('key-r1', 'REF-OTRA', true)).toBeNull()
  })

  it('R2: lee en transacción de escritura tras lockSale de esa venta (espera al request en curso)', async () => {
    const calls: string[] = []
    const stored = [refund('r1', 'PENDING_EXTERNAL', 1, 'u1')]
    const work = {
      lockSale: async (reference: string) => { calls.push(`lockSale:${reference}`) },
      findByKey: async (key: string) => { calls.push('findByKey')

 return stored.find(r => r.idempotencyKey === key) ?? null }
    } as unknown as RefundWork
    const repo: SaleRefundsRepository = { idStore: 'store',
      transaction: async fn => { calls.push('transaction')

 return fn(work) },
      read: async fn => { calls.push('read')

 return fn(work) } }
    const useCase = new ManageSaleRefundsUseCase(repo, { id: 'u1', storeId: 'store' })

    expect(await useCase.findByKey('key-r1', ' REF-1 ', false)).toMatchObject({ id: 'r1' })
    expect(calls).toEqual(['transaction', 'lockSale:REF-1', 'findByKey'])
  })
})

describe('confirmExternal con reintegro', () => {
  it('marca CATALOG para que el front refresque inventario', async () => {
    const h = harness(sale([line('a', 3, 300000n)], 'CARD'), [refund('r1', 'PENDING_EXTERNAL', 1, 'u1')], [], 'u2')

    await h.useCase.confirmExternal({ refundId: 'r1', externalReference: 'EXT-1', externallyVerified: true, idempotencyKey: 'c1' })
    // Primero se bloquean las filas de stock (orden determinista), luego se reintegra y por último se avisa al front.
    expect(h.signals).toEqual(['LOCK', 'RESTORE', 'CATALOG'])
  })
  it('sin RESTOCK no marca CATALOG', async () => {
    const h = harness(sale([line('a', 3, 300000n)], 'CARD'), [refund('r1', 'PENDING_EXTERNAL', 1, 'u1', 'DAMAGED')], [], 'u2')

    await h.useCase.confirmExternal({ refundId: 'r1', externalReference: 'EXT-1', externallyVerified: true, idempotencyKey: 'c1' })
    expect(h.signals).not.toContain('CATALOG')
    expect(h.signals).not.toContain('RESTORE')
  })
})
