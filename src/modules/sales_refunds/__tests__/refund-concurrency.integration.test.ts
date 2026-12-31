/** @jest-environment node */
import { createHash } from 'node:crypto'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Concurrencia e idempotencia de devoluciones sobre un tenant real.
 *
 * Limitación: en SQLite (por defecto) SequelizeCashRepository encola las transacciones del proceso
 * (BEGIN IMMEDIATE + cola), así que los Promise.all se ejecutan serializados y aquí se verifica el
 * resultado final (una sola devolución, stock y caja movidos una vez, saldo nunca negativo). Con
 * `TEST_DB=postgres` las mismas solicitudes compiten de verdad por los bloqueos de fila (lockSale, lockSession).
 */
const STORE = 'store-refund-concurrency-it'
const cashier = { id: 'cashier-cc', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(120_000)

const PRICE = 10000
const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  refunds: require('../main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(cashier).refunds,
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers
})
const context = {
  restaurant: STORE,
  User: { id: cashier.id, restaurant: { idStore: STORE } },
  pubsub: { publish: jest.fn(async () => undefined) }
}

type Row = Record<string, unknown>

describe('Devoluciones concurrentes e idempotencia — integración', () => {
  let cashMethodId: string
  let sellerSession: string
  let refundSession: string
  let tightSession: string
  const products: string[] = []

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()
    const registers: string[] = []

    for (const code of ['CAJA-V', 'CAJA-D', 'CAJA-T']) {
      registers.push((await cash.operations.saveRegister({
        code, name: code, defaultFloat: '100000.00', minimumFloat: '50000.00',
        closingTolerance: '0.00', blindCountRequired: false, active: true
      })).id)
    }
    const methods = await cash.financialMethodReader.findAll(STORE)

    cashMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    const open = async (registerId: string, key: string) => (await cash.operations.open({
      registerId, details: [{ denominationMinor: '5000000', quantity: 2 }],
      source: 'TREASURY', reference: 'Fondo', idempotencyKey: key, selectedPaymentMethodIds: [cashMethodId]
    })).id as string

    sellerSession = await open(registers[0], 'open-v')
    refundSession = await open(registers[1], 'open-d')
    tightSession = await open(registers[2], 'open-t')
    for (const code of ['A', 'B']) {
      products.push(String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
        pName: `Producto ${code}`, pCode: `CC-${code}`, ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: true, stock: 50
      })).get('pId')))
    }
  })
  afterAll(() => sandbox.teardown())

  /** Venta en efectivo en la caja vendedora: una línea por producto con su cantidad. */
  const sell = async (ref: string, lines: Array<[productId: string, quantity: number]>) => {
    const totalValue = lines.reduce((sum, [, q]) => sum + PRICE * q, 0)
    const total = totalValue.toFixed(2)

    expect(await lazy().orders.Mutation.registerSalesStore(null, {
      input: lines.map(([pId, cantProducts], i) => ({ pId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}-${i}`, cantProducts, comments: '', dataExtra: [], dataOptional: [] })),
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashMethodId, cashSessionId: sellerSession,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: totalValue,
      paymentInput: { methodId: cashMethodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context)).toMatchObject({ success: true })
  }
  const stockOf = async (pId: string) => Number((await sandbox.db.models.Product.schema(sandbox.db.tenant).findByPk(pId)).get('stock'))
  const balance = async (sessionId = refundSession) => BigInt((await lazy().cash.operations.getSession(sessionId)).expectedBalanceMinor)
  const rows = (sql: string, replacements: Row = {}) =>
    sandbox.db.connect().query(sql.replace(/\$\{t\}/g, sandbox.db.tenant), { type: 'SELECT', replacements }) as Promise<Row[]>
  const refundsOf = (ref: string) => rows('SELECT "id","status","requestHash" FROM "${t}.sale_refunds" WHERE "saleReference"=:ref', { ref })
  const refundCashMoves = (ref: string) => rows('SELECT "amountMinor" FROM "${t}.cash_movements" WHERE "type"=\'REFUND_CASH\' AND "reference"=:ref', { ref })
  /** Kardex de reintegros de una venta, comparable entre ventas: producto, cantidad y tipo. */
  const kardexOf = async (ref: string) => {
    const ids = new Set((await refundsOf(ref)).map(r => String(r.id)))

    return (await rows('SELECT "pId","delta","type","meta" FROM "${t}.stock_history" WHERE "type"=\'RESTOCK\''))
      .filter(r => ids.has(JSON.parse(String(r.meta)).refundId))
      .map(r => `${String(r.pId)}:${Number(r.delta)}:${JSON.parse(String(r.meta)).kind}`).sort()
  }
  const lines = async (ref: string) => (await lazy().refunds.preview(ref)).lines as Array<{ shoppingCartId: string, productName: string }>
  const settled = <T>(promises: Array<Promise<T>>) => Promise.allSettled(promises)
  const codeOf = (result: PromiseSettledResult<unknown>) => result.status === 'rejected' ? (result.reason as { code?: string }).code : null

  it('(a) dos devoluciones de la misma unidad: una COMPLETED, la otra rechazada; stock y caja una sola vez', async () => {
    await sell('CC-A', [[products[0], 1]])
    const [line] = await lines('CC-A')
    const [stock0, cash0] = [await stockOf(products[0]), await balance()]
    const ask = (key: string) => lazy().refunds.request({ saleReference: 'CC-A', scope: 'SELECTED', cashSessionId: refundSession,
      items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }], reason: 'Doble', idempotencyKey: key })
    const results = await settled([ask('cc-a-1'), ask('cc-a-2')])
    const ok = results.filter(r => r.status === 'fulfilled') as Array<PromiseFulfilledResult<{ status: string }>>

    expect(ok).toHaveLength(1)
    expect(ok[0].value.status).toBe('COMPLETED')
    expect(['REFUND_NOTHING_LEFT', 'REFUND_QUANTITY_EXCEEDED']).toContain(codeOf(results.find(r => r.status === 'rejected')!))
    expect(await stockOf(products[0])).toBe(stock0 + 1)
    expect(await refundsOf('CC-A')).toHaveLength(1)
    expect(await refundCashMoves('CC-A')).toHaveLength(1)
    expect(await balance()).toBe(cash0 - BigInt(PRICE * 100))
  })

  it('(b) dos ventas distintas desde la misma caja con saldo para una: una pasa, la otra REFUND_CASH_INSUFFICIENT', async () => {
    const big = PRICE * 6

    await sell('CC-B1', [[products[0], 6]])
    await sell('CC-B2', [[products[0], 6]])
    // Caja propia con fondo de 100.000: una devolución de 60.000 cabe, dos no.
    const cash0 = await balance(tightSession)

    expect(cash0).toBe(10000000n)
    const ask = (ref: string) => lazy().refunds.request({ saleReference: ref, scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK',
      cashSessionId: tightSession, reason: 'Saldo', idempotencyKey: `key-${ref}` })
    const results = await settled([ask('CC-B1'), ask('CC-B2')])

    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(codeOf(results.find(r => r.status === 'rejected')!)).toBe('REFUND_CASH_INSUFFICIENT')
    const after = await balance(tightSession)

    expect(after).toBe(cash0 - BigInt(big * 100))
    expect(after >= 0n).toBe(true)
    expect((await refundCashMoves('CC-B1')).length + (await refundCashMoves('CC-B2')).length).toBe(1)
  })

  it('(c) doble clic: misma llave y mismo contenido concurrentes producen una sola devolución', async () => {
    await sell('CC-C', [[products[0], 2]])
    const [line] = await lines('CC-C')
    const [stock0, cash0] = [await stockOf(products[0]), await balance()]
    const ask = () => lazy().refunds.request({ saleReference: 'CC-C', scope: 'SELECTED', cashSessionId: refundSession,
      items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }], reason: 'Clic', idempotencyKey: 'cc-c' })
    const [first, second] = await Promise.all([ask(), ask()])

    expect(second.id).toBe(first.id)
    expect(second).toMatchObject({ status: 'COMPLETED', amountMinor: first.amountMinor })
    expect(await refundsOf('CC-C')).toHaveLength(1)
    expect(await refundCashMoves('CC-C')).toHaveLength(1)
    expect(await stockOf(products[0])).toBe(stock0 + 1)
    expect(await balance()).toBe(cash0 - BigInt(PRICE * 100))
  })

  it('(d) misma llave con contenido distinto concurrente: REFUND_IDEMPOTENCY_CONFLICT y una sola devolución', async () => {
    const [line] = await lines('CC-C')
    const ask = (reason: string) => lazy().refunds.request({ saleReference: 'CC-C', scope: 'SELECTED', cashSessionId: refundSession,
      items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }], reason, idempotencyKey: 'cc-d' })
    const results = await settled([ask('Primero'), ask('Otro motivo')])

    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(codeOf(results.find(r => r.status === 'rejected')!)).toBe('REFUND_IDEMPOTENCY_CONFLICT')
    expect(await refundsOf('CC-C')).toHaveLength(2)
  })

  describe('hash de idempotencia canónico', () => {
    let ids: string[]

    beforeAll(async () => {
      await sell('CC-H', [[products[0], 2], [products[1], 2]])
      ids = (await lines('CC-H')).map(l => l.shoppingCartId)
    })

    it('otro orden de claves y de líneas, y null en vez de omitido, es la misma devolución', async () => {
      const first = await lazy().refunds.request({ saleReference: 'CC-H', scope: 'SELECTED', cashSessionId: sellerSession, reason: 'Orden',
        idempotencyKey: 'cc-h-1', items: ids.map(shoppingCartId => ({ shoppingCartId, quantity: 1, disposition: 'RESTOCK' })) })
      const cash0 = await balance(sellerSession)
      const reordered = await lazy().refunds.request({ idempotencyKey: 'cc-h-1', reason: 'Orden', defaultDisposition: null, cashSessionId: sellerSession,
        items: [...ids].reverse().map(shoppingCartId => ({ disposition: 'RESTOCK', quantity: 1, shoppingCartId })), scope: 'SELECTED', saleReference: 'CC-H' })

      expect(reordered.id).toBe(first.id)
      expect(await balance(sellerSession)).toBe(cash0)
      await expect(lazy().refunds.request({ saleReference: 'CC-H', scope: 'SELECTED', cashSessionId: sellerSession, reason: 'Orden',
        idempotencyKey: 'cc-h-1', items: ids.map(shoppingCartId => ({ shoppingCartId, quantity: 1, disposition: 'DAMAGED' })) }))
        .rejects.toMatchObject({ code: 'REFUND_IDEMPOTENCY_CONFLICT' })
    })

    it('una llave guardada con el hash legado no da conflicto falso', async () => {
      const input = { saleReference: 'CC-H', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK', cashSessionId: sellerSession, reason: 'Legado', idempotencyKey: 'cc-h-legacy' }
      const first = await lazy().refunds.request(input)
      // Hash previo a la canonicalización: JSON.stringify del payload tal como llegó.
      const legacy = createHash('sha256').update(JSON.stringify({ input, actor: cashier.id })).digest('hex')

      expect((await refundsOf('CC-H')).find(r => r.id === first.id)?.requestHash).not.toBe(legacy)
      await sandbox.db.connect().query(`UPDATE "${sandbox.db.tenant}.sale_refunds" SET "requestHash"=:legacy WHERE "id"=:id`, { replacements: { legacy, id: first.id } })
      expect((await lazy().refunds.request(input)).id).toBe(first.id)
      await expect(lazy().refunds.request({ ...input, reason: 'Otro' })).rejects.toMatchObject({ code: 'REFUND_IDEMPOTENCY_CONFLICT' })
    })
  })

  it('P3: líneas en orden inverso dan el mismo stock y kardex que en orden directo', async () => {
    await sell('CC-K1', [[products[0], 1], [products[1], 1]])
    await sell('CC-K2', [[products[0], 1], [products[1], 1]])
    const refundIn = async (ref: string, reverse: boolean) => {
      const sold = await lines(ref)
      const ordered = reverse ? [...sold].reverse() : sold
      const before = [await stockOf(products[0]), await stockOf(products[1])]

      await lazy().refunds.request({ saleReference: ref, scope: 'SELECTED', cashSessionId: sellerSession, reason: 'Orden', idempotencyKey: `key-${ref}`,
        items: ordered.map(l => ({ shoppingCartId: l.shoppingCartId, quantity: 1, disposition: 'RESTOCK' })) })

      return [(await stockOf(products[0])) - before[0], (await stockOf(products[1])) - before[1]]
    }

    expect(await refundIn('CC-K1', false)).toEqual([1, 1])
    expect(await refundIn('CC-K2', true)).toEqual([1, 1])
    const kardex = await kardexOf('CC-K1')

    expect(kardex).toEqual(products.map(p => `${p}:1:PRODUCT`).sort())
    expect(await kardexOf('CC-K2')).toEqual(kardex)
  })

  it('S1/S2: línea con catálogo de otro comercio — preview la marca, RESTOCK falla sin mover nada, NO_STOCK sí devuelve', async () => {
    const foreign = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pName: 'Producto ajeno', pCode: 'CC-F', ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: true, stock: 50
    })).get('pId'))

    await sell('CC-S', [[products[0], 1], [foreign, 1]])
    // Solo en el sandbox: el catálogo de la línea pasa a otro comercio, como los productos de relleno del esquema.
    await sandbox.db.connect().query(`UPDATE "${sandbox.db.tenant}.product_models" SET "idStore"='other-store-it' WHERE "pId"=:id`, { replacements: { id: foreign } })
    const preview = (await lazy().refunds.preview('CC-S')).lines as Array<{ shoppingCartId: string, productName: string, restockBlockedReason: string | null, blockedReason: string | null }>
    const own = preview.find(l => l.productName !== 'Producto ajeno')!
    const other = preview.find(l => l.productName === 'Producto ajeno')!

    expect([own.restockBlockedReason, other.restockBlockedReason, other.blockedReason]).toEqual([null, 'STOCK_MISSING', null])
    const [stock0, cash0] = [await stockOf(products[0]), await balance(sellerSession)]
    const error = await lazy().refunds.request({ saleReference: 'CC-S', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK',
      cashSessionId: sellerSession, reason: 'Ajeno', idempotencyKey: 'cc-s-1' }).catch((e: unknown) => e)

    expect(error).toMatchObject({ code: 'REFUND_STOCK_MISSING', details: { lines: [
      { shoppingCartId: other.shoppingCartId, productName: 'Producto ajeno', catalogProductId: foreign, reason: 'OTHER_STORE' }
    ] } })
    expect((error as Error).message).toContain('«Producto ajeno» no está en el inventario de este comercio (pertenece a otro comercio)')
    // Rollback total: ni stock, ni caja, ni devolución.
    expect([await stockOf(products[0]), await balance(sellerSession), (await refundsOf('CC-S')).length]).toEqual([stock0, cash0, 0])
    const ok = await lazy().refunds.request({ saleReference: 'CC-S', scope: 'SELECTED', cashSessionId: sellerSession, reason: 'Ajeno', idempotencyKey: 'cc-s-2',
      items: [{ shoppingCartId: own.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }, { shoppingCartId: other.shoppingCartId, quantity: 1, disposition: 'NO_STOCK' }] })

    expect(ok.status).toBe('COMPLETED')
    expect(await stockOf(products[0])).toBe(stock0 + 1)
    expect(await balance(sellerSession)).toBe(cash0 - BigInt(2 * PRICE * 100))
  })
})
