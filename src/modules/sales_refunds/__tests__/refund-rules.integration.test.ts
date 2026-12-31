/** @jest-environment node */
import { stockNoticesOf } from '../../cash_management/__tests__/support/stock-notices'
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Reglas finas de devoluciones y cancelaciones sobre un tenant real en SQLite:
 * disposición por línea y kardex, tope de efectivo, idempotencia y conflictos
 * de clave, y cancelación de un pedido sin cobro.
 */
const STORE = 'store-refund-rules-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(120_000)

const PRICE = 10000
const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  refunds: require('../main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(cashier).refunds,
  cancellations: require('../../sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory(cashier),
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers
})
const context = {
  restaurant: STORE,
  User: { id: cashier.id, restaurant: { idStore: STORE } },
  pubsub: { publish: jest.fn(async () => undefined) }
}

describe('Reglas de devolución y cancelación — integración SQLite', () => {
  let sessionId: string
  let cashMethodId: string
  let productId: string

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()
    const register = await cash.operations.saveRegister({
      code: 'CAJA-1', name: 'Caja principal', defaultFloat: '100000.00', minimumFloat: '50000.00',
      closingTolerance: '0.00', blindCountRequired: false, active: true
    })
    const methods = await cash.financialMethodReader.findAll(STORE)

    cashMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    sessionId = (await cash.operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }],
      source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashMethodId]
    })).id
    const product = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pName: 'Empanada', pCode: 'EMP-1', ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: true, stock: 50
    })

    productId = String(product.get('pId'))
  })
  afterAll(() => sandbox.teardown())

  const stock = async () => Number((await sandbox.db.models.Product.schema(sandbox.db.tenant).findByPk(productId)).get('stock'))
  const balance = async () => BigInt((await lazy().cash.operations.getSession(sessionId)).expectedBalanceMinor)
  const restocks = async (refundId: string) => (await sandbox.db.models.StockHistory.schema(sandbox.db.tenant).findAll({
    where: { type: 'RESTOCK' }, raw: true
  })).filter((r: any) => String(r.meta).includes(refundId))
  const sell = async (ref: string, quantity: number, soldProductId = productId) => {
    const total = (PRICE * quantity).toFixed(2)
    const result = await lazy().orders.Mutation.registerSalesStore(null, {
      input: [{ pId: soldProductId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: quantity, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashMethodId, cashSessionId: sessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE * quantity,
      paymentInput: { methodId: cashMethodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context)

    expect(result).toMatchObject({ success: true })
  }
  const lineOf = async (ref: string) => (await lazy().refunds.preview(ref)).lines[0]
  const notifiedBy = async (run: () => Promise<unknown>) => (await stockNoticesOf(STORE, run)).notices.map(({ unitId, onHand }) => ({ unitId, onHand }))

  describe('aviso de existencias en tiempo real', () => {
    const refund = async (reference: string, disposition: string, idempotencyKey: string) => {
      const line = await lineOf(reference)

      return await lazy().refunds.request({ saleReference: reference, scope: 'SELECTED', cashSessionId: sessionId,
        items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition }], reason: 'Aviso', idempotencyKey })
    }

    it('la devolución que reintegra avisa al confirmarse; la que no reintegra, no', async () => {
      await sell('R-RT', 3)
      const before = await stock()

      expect(await notifiedBy(() => refund('R-RT', 'RESTOCK', 'rt-a'))).toEqual([{ unitId: productId, onHand: before + 1 }])
      expect(await notifiedBy(() => refund('R-RT', 'DAMAGED', 'rt-b'))).toEqual([])
      // Repetir la misma llave no reintegra otra vez ni vuelve a avisar.
      expect(await notifiedBy(() => refund('R-RT', 'RESTOCK', 'rt-a'))).toEqual([])
      expect(await stock()).toBe(before + 1)
    })

    it('cancelar la venta completa también avisa', async () => {
      await sell('R-RTC', 2)
      const before = await stock()

      expect(await notifiedBy(() => lazy().cancellations.request({ saleReference: 'R-RTC', disposition: 'RESTOCK', cashSessionId: sessionId, reason: 'Aviso', idempotencyKey: 'rt-c' })))
        .toEqual([{ unitId: productId, onHand: before + 2 }])
    })
  })

  describe('disposición por línea y kardex', () => {
    it('RESTOCK devuelve el dinero, reintegra stock y deja una fila RESTOCK en el kardex', async () => {
      await sell('R-1', 3)
      const [stock0, cash0] = [await stock(), await balance()]
      const line = await lineOf('R-1')
      const refund = await lazy().refunds.request({ saleReference: 'R-1', scope: 'SELECTED', cashSessionId: sessionId,
        items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }], reason: 'Sobró', idempotencyKey: 'r1-a' })

      expect(refund.status).toBe('COMPLETED')
      expect(await stock()).toBe(stock0 + 1)
      expect(await balance()).toBe(cash0 - BigInt(PRICE * 100))
      const rows = await restocks(refund.id)

      expect(rows).toHaveLength(1)
      expect(Number(rows[0].delta)).toBe(1)
      // N1: la devolución expone el reparto fiscal de cada línea; esta venta no tiene desglose fiscal → null, nunca 0.
      const stored = (await lazy().refunds.list('R-1')).find((row: any) => row.id === refund.id)

      expect(stored.items).toHaveLength(1)
      expect(stored.items[0]).toMatchObject({ amountMinor: String(PRICE * 100), taxCode: null, taxRate: null, taxBaseMinor: null, taxAmountMinor: null })
      // 2.4: el reintegro apunta a la devolución y la salida por venta a la referencia de la venta.
      expect(rows[0]).toMatchObject({ sourceDocType: 'REFUND', sourceDocId: refund.id })
      const sale = await sandbox.db.models.StockHistory.schema(sandbox.db.tenant).findAll({ where: { type: 'DECREMENT', sourceDocId: 'R-1' }, raw: true })

      expect(sale.map((row: any) => [row.pId, Number(row.delta), row.sourceDocType])).toEqual([[productId, -3, 'SALE']])
    })

    it.each(['DAMAGED', 'NO_STOCK'])('%s devuelve el dinero pero no reintegra stock ni escribe RESTOCK', async (disposition) => {
      const [stock0, cash0] = [await stock(), await balance()]
      const line = await lineOf('R-1')
      const refund = await lazy().refunds.request({ saleReference: 'R-1', scope: 'SELECTED', cashSessionId: sessionId,
        items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition }], reason: 'Dañado', idempotencyKey: `r1-${disposition}` })

      expect(refund.status).toBe('COMPLETED')
      expect(await stock()).toBe(stock0)
      expect(await balance()).toBe(cash0 - BigInt(PRICE * 100))
      expect(await restocks(refund.id)).toHaveLength(0)
    })

    it('sin unidades restantes rechaza la devolución sin mover nada', async () => {
      const [stock0, cash0] = [await stock(), await balance()]

      await expect(lazy().refunds.request({ saleReference: 'R-1', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK',
        cashSessionId: sessionId, reason: 'Otra vez', idempotencyKey: 'r1-empty' })).rejects.toMatchObject({ code: 'REFUND_NOTHING_LEFT' })
      expect([await stock(), await balance()]).toEqual([stock0, cash0])
    })
  })

  describe('tope e idempotencia', () => {
    it('no repite una línea dentro de la misma devolución', async () => {
      await sell('R-2', 2)
      const line = await lineOf('R-2')

      await expect(lazy().refunds.request({ saleReference: 'R-2', scope: 'SELECTED', cashSessionId: sessionId, reason: 'Dup', idempotencyKey: 'r2-dup',
        items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }, { shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }] })).rejects.toMatchObject({ code: 'REFUND_DUPLICATE_LINE' })
    })

    it('nunca devuelve más efectivo del cobrado en la venta', async () => {
      const cash0 = await balance()
      const line = await lineOf('R-2')

      await expect(lazy().refunds.request({ saleReference: 'R-2', scope: 'SELECTED', cashSessionId: sessionId, reason: 'Exceso', idempotencyKey: 'r2-over',
        items: [{ shoppingCartId: line.shoppingCartId, quantity: 3, disposition: 'RESTOCK' }] })).rejects.toThrow()
      const full = await lazy().refunds.request({ saleReference: 'R-2', scope: 'FULL_REMAINING', defaultDisposition: 'RESTOCK',
        cashSessionId: sessionId, reason: 'Todo', idempotencyKey: 'r2-full' })

      expect(BigInt(full.amountMinor)).toBe(BigInt(PRICE * 2 * 100))
      expect(await balance()).toBe(cash0 - BigInt(PRICE * 2 * 100))
    })

    it('la misma clave con otro contenido es un conflicto, no una segunda devolución', async () => {
      await sell('R-3', 2)
      const line = await lineOf('R-3')
      const ask = (quantity: number) => lazy().refunds.request({ saleReference: 'R-3', scope: 'SELECTED', cashSessionId: sessionId, reason: 'Una',
        idempotencyKey: 'r3-key', items: [{ shoppingCartId: line.shoppingCartId, quantity, disposition: 'RESTOCK' }] })
      const first = await ask(1)
      const cash0 = await balance()

      expect((await ask(1)).id).toBe(first.id)
      await expect(ask(2)).rejects.toMatchObject({ code: 'REFUND_IDEMPOTENCY_CONFLICT' })
      expect(await balance()).toBe(cash0)
    })
  })

  describe('cancelaciones', () => {
    it('reintentar la cancelación devuelve la misma operación y no paga dos veces', async () => {
      await sell('C-1', 2)
      const input = { saleReference: 'C-1', reason: 'Error de caja', idempotencyKey: 'c1', disposition: 'RESTOCK', cashSessionId: sessionId }
      const first = await lazy().cancellations.request(input)

      expect(first.operationPhase).toBe('RECORDED_CASH')
      const [stock0, cash0] = [await stock(), await balance()]
      const replay = await lazy().cancellations.request(input)

      expect(replay.operationId).toBe(first.operationId)
      expect([await stock(), await balance()]).toEqual([stock0, cash0])
    })

    it('la misma clave con otro motivo es un conflicto', async () => {
      await expect(lazy().cancellations.request({ saleReference: 'C-1', reason: 'Otro motivo', idempotencyKey: 'c1',
        disposition: 'RESTOCK', cashSessionId: sessionId })).rejects.toMatchObject({ code: 'CANCELLATION_IDEMPOTENCY_CONFLICT' })
    })

    it('una venta ya cancelada no admite una segunda cancelación', async () => {
      await expect(lazy().cancellations.request({ saleReference: 'C-1', reason: 'Error de caja', idempotencyKey: 'c1-bis',
        disposition: 'RESTOCK', cashSessionId: sessionId })).rejects.toMatchObject({ code: 'CANCELLATION_NOT_AVAILABLE' })
    })

    it('un pedido sin cobro se rechaza sin movimientos y el reintento es idempotente', async () => {
      const types = await sandbox.db.connect().query(
        `SELECT "idStatus","state","name" FROM "${sandbox.db.tenant}.order_status_types" ORDER BY "state"`, { type: 'SELECT' }) as any[]
      const pending = types.find(t => Number(t.state) === 1)

      await (require('../../status_order/__tests__/support/seed-sale') as typeof import('../../status_order/__tests__/support/seed-sale'))
        .seedSale(STORE, { idStatus: pending.idStatus, cartRef: 'CART-U-1', pCodeRef: 'U-1', totalProductsPrice: 0, clientId: cashier.id })
      const cash0 = await balance()
      const input = { saleReference: 'U-1', reason: 'Cliente no llegó', idempotencyKey: 'u1' }
      const view = await lazy().cancellations.cancelUnpaidOrder(input)

      expect(view).toMatchObject({ cancellationStatus: 'ORDER_REJECTED', operationPhase: 'ORDER_REJECTED', canRequest: false })
      const replay = await lazy().cancellations.cancelUnpaidOrder(input)

      expect(replay.operationId).toBe(view.operationId)
      await expect(lazy().cancellations.cancelUnpaidOrder({ ...input, reason: 'Otro' }))
        .rejects.toMatchObject({ code: 'CANCELLATION_IDEMPOTENCY_CONFLICT' })
      const [order] = await (require('../../status_order/__tests__/support/seed-sale') as typeof import('../../status_order/__tests__/support/seed-sale')).saleIndexRows(STORE, '"pCodeRef" = :ref', { ref: 'U-1' }) as any[]

      expect(types.find(t => t.idStatus === order.idStatus).name).toBe('RECHAZADA')
      expect(await balance()).toBe(cash0)
    })

    it('un pedido con cobro no se puede rechazar como no pagado', async () => {
      await expect(lazy().cancellations.cancelUnpaidOrder({ saleReference: 'C-1', reason: 'x', idempotencyKey: 'u-paid' }))
        .rejects.toMatchObject({ code: expect.stringMatching(/^CANCELLATION_UNPAID_/) })
    })
  })

  it.each(['refund', 'cancellation'])('F11: devolución parcial seguida de %s conserva costo y asientos', async (lastAction) => {
    const id = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pName: 'Costo fraccionado', pCode: `F11-${lastAction}`, ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: true, stock: 3
    })).get('pId'))
    const { purchasesResolvers } = require('@modules/purchases/interfaces/graphql/resolvers/purchases.resolver')

    expect(await purchasesResolvers.Mutation.openInventoryValuation(null, {
      idempotencyKey: `open-${id}`, lines: [{ unitType: 'PRODUCT', unitId: id, unitCost: '1' }]
    }, context)).toMatchObject({ success: true })
    const { SequelizeCostLayerModel } = require('@modules/inventory_valuation/infrastructure/db/sequelize/models/sequelize-cost-layer.model')
    const layers = SequelizeCostLayerModel.schema(sandbox.db.tenant)
    // El costo congelado vive en las particiones de ventas (sale_cost_line): se lee por la misma ruta de producción.
    const costs = {
      findAll: async ({ where }: { where: { saleRef: string, kind: string } }): Promise<any[]> => {
        const sql = require('@shared/infrastructure/persistence/partitioning').sequelizeSqlPort(STORE)
        const parts = await require('@modules/partitioning/main/partition-catalog').partitionRouter.forRange(sql, 'sale_cost_line', null, null)

        return await sql.query(parts.map((table: unknown) => `SELECT "saleId", "costMinor" FROM ${String(table)} WHERE "saleRef" = :ref AND "kind" = :kind`).join(' UNION ALL '), { ref: where.saleRef, kind: where.kind })
      }
    }

    await layers.update({ valueMinor: '10000' }, { where: { unitType: 'PRODUCT', unitId: id } })
    const ref = `F11-${lastAction}`

    await sell(ref, 2, id)
    const sold = await costs.findAll({ where: { saleRef: ref, kind: 'SALE' } })

    expect(sold).toHaveLength(1)
    expect(BigInt(sold[0].costMinor)).toBe(6667n)
    const line = await lineOf(ref)
    const first = { saleReference: ref, scope: 'SELECTED', cashSessionId: sessionId, reason: 'Primera unidad', idempotencyKey: `${ref}-first`,
      items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }] }
    const partial = await lazy().refunds.request(first)

    expect(partial.status).toBe('COMPLETED')
    expect((await lazy().refunds.request(first)).id).toBe(partial.id)
    if (lastAction === 'cancellation') {
      const input = { saleReference: ref, reason: 'Cancelar restante', idempotencyKey: `${ref}-last`, disposition: 'RESTOCK', cashSessionId: sessionId }
      const cancelled = await lazy().cancellations.request(input)

      expect(cancelled.operationPhase).toBe('RECORDED_CASH')
      expect((await lazy().cancellations.request(input)).operationId).toBe(cancelled.operationId)
    } else {
      expect((await lazy().refunds.request({ ...first, idempotencyKey: `${ref}-last` })).status).toBe('COMPLETED')
    }
    const returned = await costs.findAll({ where: { saleRef: ref, kind: 'RETURN' } })

    expect(returned.map((row: any) => Number(row.costMinor)).sort((a: number, b: number) => a - b)).toEqual([3333, 3334])
    const layer = await layers.findOne({ where: { unitType: 'PRODUCT', unitId: id }, raw: true })

    expect(Number(layer.qtyOnHand)).toBe(3)
    expect(BigInt(layer.valueMinor)).toBe(10000n)
    expect(Number((await sandbox.db.models.Product.schema(sandbox.db.tenant).findByPk(id)).get('stock'))).toBe(3)
    const tx = new (require('@modules/cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(STORE)
    const totals = await tx.read(async (port: any) => await port.query(
      `SELECT a."code", SUM(l."debitMinor" - l."creditMinor") AS "net" FROM ${port.table('journal_entry_lines')} l
       JOIN ${port.table('journal_entries')} e ON e."id"=l."entryId"
       JOIN ${port.table('accounting_accounts')} a ON a."id"=l."accountId"
       WHERE l."saleId"=:saleId AND e."sourceType" IN ('SALE_COST','REFUND_COST') GROUP BY a."code"`, { saleId: sold[0].saleId }))

    expect(totals.map((row: any) => [row.code, Number(row.net)]).sort()).toEqual([['1435', 0], ['6135', 0]])
  })
})
