/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * RT-05 (red team) — integridad de inventario sobre un tenant SQLite real.
 * Oráculo independiente: lee product_models / inventory_reservations / stock_history con SQL
 * directo y exige, tras cada operación: stock == Σ delta (si manageStock), reservado ≥ 0,
 * disponible ≤ físico, y el valor físico esperado calculado a mano por el test.
 * Los `it` marcados [RT-05-xx] documentan hallazgos: afirman el comportamiento CORRECTO,
 * por lo que fallan mientras el defecto exista.
 */
const STORE = 'rt05-stock-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(180_000)

const T1 = 'a1111111-1111-4111-8111-111111111111'
const T2 = 'a2222222-2222-4222-8222-222222222222'
const T3 = 'a3333333-3333-4333-8333-333333333333'

describe('RT-05 integridad de stock, mesas y pendientes — SQLite', () => {
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const sql = async <T = Record<string, unknown>>(query: string, replacements: Record<string, unknown> = {}) =>
    await sandbox.db.connect().query(query, { type: 'SELECT', replacements }) as T[]
  const exec = async (query: string, replacements: Record<string, unknown> = {}) => { await sandbox.db.connect().query(query, { replacements }) }
  const L = () => ({
    TableSessionService: require('../../tables/application/table-sessions.service').TableSessionService,
    Repo: require('../../tables/infrastructure/repositories/sequelize-table-session.repository').SequelizeTableSessionRepository,
    Catalog: require('../../tables/infrastructure/catalog/sequelize-session-catalog').SequelizeSessionCatalog,
    RegisterSaleFactory: require('../../status_order/main/factories/register-sale.factory').RegisterSaleFactory,
    tableSessionSettlement: require('../../tables/main/factories/table-sessions.factory').tableSessionSettlement,
    pendingSaleSettlement: require('../../pending_sales/main/factories/pending-sales.factory').pendingSaleSettlement,
    Pending: require('../../pending_sales/main/factories/pending-sales.factory').PendingSalesFactory,
    StockFactory: require('../main/factories/stock.factory').StockServicesTenantFactory,
    StockRepo: require('../infrastructure/repositories/sequelize.controller.repository').SequelizeStockRepository,
    resolvers: require('../interfaces/graphql/resolvers/stock.resolver').stockResolvers
  })
  const actor = { id: 'owner-1', storeId: STORE }
  const waiter2 = { id: 'owner-1', storeId: STORE }
  const tables = () => new (L().TableSessionService)(STORE, new (L().Repo)(STORE), new (L().Catalog)(STORE), { publish: () => undefined })
  const ctx = { restaurant: STORE, User: { id: 'owner-1', restaurant: { idStore: STORE } }, pubsub: { publish: async () => undefined } }
  /** Oráculo: estado físico / reservado / kardex leído con SQL independiente del código bajo prueba. */
  const audit = async (pId: string, unit: 'PRODUCT' | 'EXTRA' = 'PRODUCT') => {
    const [tbl, pk] = unit === 'PRODUCT' ? ['product_models', 'pId'] : ['products_extras', 'exPid']
    const [row] = await sql<{ stock: number; manageStock: number }>(`SELECT "stock","manageStock" FROM ${table(tbl)} WHERE "${pk}"=:id`, { id: pId })
    const [r] = await sql<{ r: number | null }>(`SELECT SUM("quantity"-"consumedQty"-"releasedQty") AS "r" FROM ${table('inventory_reservations')} WHERE "unitId"=:id AND "status"='ACTIVE'`, { id: pId })
    const [k] = await sql<{ k: number | null }>(`SELECT SUM("delta") AS "k" FROM ${table('stock_history')} WHERE "pId"=:id`, { id: pId })
    const [neg] = await sql<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${table('inventory_reservations')} WHERE "unitId"=:id AND ("quantity"-"consumedQty"-"releasedQty"<0 OR "consumedQty"<0 OR "releasedQty"<0)`, { id: pId })
    const stock = Number(row.stock); const reserved = Number(r.r ?? 0)

    return { stock, reserved, available: Math.max(0, stock - reserved), kardex: Number(k.k ?? 0), managed: Boolean(Number(row.manageStock)), negativeRows: Number(neg.n) }
  }
  const invariants = async (pId: string, unit: 'PRODUCT' | 'EXTRA' = 'PRODUCT') => {
    const a = await audit(pId, unit)

    expect(a.stock).toBeGreaterThanOrEqual(0)
    expect(a.negativeRows).toBe(0)
    expect(a.available).toBeLessThanOrEqual(a.stock)
    if (a.managed && unit === 'PRODUCT') expect(a.kardex).toBe(a.stock)

    return a
  }
  let counter = 0
  const line = (pId: string, quantity: number, extras: Array<{ exPid: string; quantity: number }> = []) => ({
    pId, cantProducts: quantity, refCodePid: `ref-${pId}-${++counter}`, shoppingCartRefCode: `cart-${counter}`, ProPrice: 1000, comments: '', dataOptional: [],
    dataExtra: extras.map(extra => ({ pId, exPid: extra.exPid, exState: 1, extraName: 'Queso', extraPrice: 100, quantity: extra.quantity, newExtraPrice: 100 * extra.quantity }))
  })
  const sell = async (input: ReturnType<typeof line>[], total: number, extra: Record<string, unknown> = {}, pCodeRef = `RT5-${++counter}`) => {
    const command = { input, pCodeRef, shoppingCartRefCode: `RT5C-${counter}`, totalProductsPrice: total, change: 0, valueDelivery: 0, tip: 0, ...extra }
    const sale = L().RegisterSaleFactory({
      idStore: STORE, financialEnabled: false, cashActor: () => { throw new Error('not used') }, command: command as never,
      publish: async () => undefined, tableSessions: () => L().tableSessionSettlement(STORE), pendingSales: () => L().pendingSaleSettlement(STORE),
      publishTableSale: async () => undefined
    })

    return { result: await sale.execute(command as never, { userId: 'owner-1' }), pCodeRef }
  }
  const product = async (pId: string, stock: number, manageStock = true, extra: Record<string, unknown> = {}) => {
    await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pId, idStore: STORE, pName: pId, pCode: pId, pState: 1, sTateLogistic: 1, ProPrice: 1000, stock, manageStock, ...extra } as never)
    if (manageStock && stock > 0) await sandbox.db.models.StockHistory.schema(sandbox.db.tenant).create({ pId, delta: stock, type: 'RESTOCK', meta: '{"initial":true}', createdAt: new Date(), updatedAt: new Date() })
  }
  const code = async (p: Promise<unknown>) => { try { await p

 return 'OK' } catch (e) { return (e as { code?: string }).code ?? (e as Error).name } }

  beforeAll(async () => {
    await sandbox.setup()
    const now = new Date().toISOString()

    for (const [tableId, name] of [[T1, 'Mesa 1'], [T2, 'Mesa 2'], [T3, 'Mesa 3']] as const) {
      await exec(`INSERT INTO ${table('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt") VALUES (:tableId,:name,4,'Salón',1,:now,:now)`, { tableId, name, now })
    }
  })
  afterAll(() => sandbox.teardown())
  afterEach(async () => {
    for (const entry of await tables().floor()) {
      if (entry.session) await tables().cancel({ sessionId: entry.session.session.sessionId, reason: 'reset' }, actor, { canApprove: true })
    }
  })

  // ───────────── Stock ─────────────
  it('stock negativo: venta > disponible se rechaza y no mueve físico ni kardex', async () => {
    await product('neg', 3)
    const r = await sell([line('neg', 4)], 4000)

    expect(r.result.success).toBe(false)
    expect(await invariants('neg')).toMatchObject({ stock: 3, kardex: 3 })
  })

  it('cantidad 0 / negativa / fraccionaria en la línea no mueve stock', async () => {
    await product('qty', 5)
    for (const q of [0, -2, 1.5]) {
      const r = await sell([line('qty', q)], 1000 * q)

      expect(r.result.success).toBe(false)
    }
    expect(await invariants('qty')).toMatchObject({ stock: 5 })
  })

  it('venta duplicada (misma referencia) descuenta una sola vez', async () => {
    await product('dup', 5)
    const first = await sell([line('dup', 2)], 2000, {}, 'RT5-DUP')
    const second = await sell([line('dup', 2)], 2000, {}, 'RT5-DUP')

    expect([first.result.success, second.result.success]).toEqual([true, true])
    expect(await invariants('dup')).toMatchObject({ stock: 3 })
  })

  it('N21/N25: producto creado con 0 queda en 0 y sin movimiento; reposición posterior cuadra', async () => {
    const repo = new (require('../../products/infrastructure/repositories/sequelize.controller.repository').SequelizeProductRepository)(sandbox.db.tenant)
    const pId = String((await repo.create({ pName: 'Cero', ProPrice: 1000, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))

    expect(await audit(pId)).toMatchObject({ stock: 0, kardex: 0 })
    expect((await sql(`SELECT * FROM ${table('stock_history')} WHERE "pId"=:p`, { p: pId }))).toHaveLength(0)
    const res = await L().resolvers.Mutation.restockProduct(undefined, { input: { pId, stock: 3 } }, ctx)

    expect(res.success).toBe(true)
    expect(await invariants(pId)).toMatchObject({ stock: 3, kardex: 3 })
  })

  it('[RT-05-01] reactivar manageStock sobre un producto YA gestionado y agotado no fabrica stock (previousStock)', async () => {
    await product('phantom', 5)
    expect((await sell([line('phantom', 5)], 5000)).result.success).toBe(true)
    expect(await invariants('phantom')).toMatchObject({ stock: 0 })
    // Segundo empleado / doble clic: "activar control de stock" sobre un producto que ya lo tiene.
    const res = await L().resolvers.Mutation.updateManageStock(undefined, { input: { pId: 'phantom', manageStock: true } }, ctx)
    const after = await audit('phantom')

    expect({ res: res?.data?.stock, stock: after.stock }).toEqual({ res: 0, stock: 0 })
  })

  it('[RT-05-01] desactivar dos veces no borra el stock guardado; reactivar lo restaura una sola vez', async () => {
    await product('twice', 6)
    for (let i = 0; i < 2; i++) await L().resolvers.Mutation.updateManageStock(undefined, { input: { pId: 'twice', manageStock: false } }, ctx)
    expect(await audit('twice')).toMatchObject({ stock: 0, kardex: 0 })
    for (let i = 0; i < 2; i++) await L().resolvers.Mutation.updateManageStock(undefined, { input: { pId: 'twice', manageStock: true } }, ctx)
    expect(await invariants('twice')).toMatchObject({ stock: 6, kardex: 6 })
  })

  it('[RT-05-02] dos reposiciones simultáneas al mismo objetivo no duplican la entrada', async () => {
    await product('restock', 10)
    const results = await Promise.all([
      L().resolvers.Mutation.restockProduct(undefined, { input: { pId: 'restock', stock: 20 } }, ctx),
      L().resolvers.Mutation.restockProduct(undefined, { input: { pId: 'restock', stock: 20 } }, ctx)
    ])
    const a = await audit('restock')

    // Correcto: una entrada de +10 (la otra "sin cambio") → stock 20 y Σ delta 20.
    expect({ ok: results.filter(r => r.success).length, stock: a.stock, kardex: a.kardex }).toEqual({ ok: 1, stock: 20, kardex: 20 })
  })

  it('reposición concurrente con una venta: no se pierde la venta (stock == Σ delta)', async () => {
    await product('race', 10)
    await Promise.all([
      L().resolvers.Mutation.restockProduct(undefined, { input: { pId: 'race', stock: 15 } }, ctx),
      sell([line('race', 2)], 2000)
    ])
    const a = await audit('race')

    expect({ stock: a.stock, kardex: a.kardex }).toEqual({ stock: a.kardex, kardex: a.kardex })
  })

  it('API legada StockService.reserve/release: no respeta reservas de mesa ni el máximo liberable (latente, sin llamadores)', async () => {
    await product('legacy', 12)
    const { session } = await tables().open({ tableId: T1 }, actor)

    await tables().addItems({ sessionId: session.sessionId, items: [{ pId: 'legacy', quantity: 7 }] }, actor)
    const svc = L().StockFactory(STORE, undefined as never)
    const reserve = await code(sandbox.db.connect().transaction((tx: never) => svc.reserve('legacy', 10, tx)))
    const release = await code(sandbox.db.connect().transaction((tx: never) => svc.release('legacy', 50, tx)))
    const a = await audit('legacy')

    // Documenta el comportamiento: reserve toma unidades comprometidas y release suma sin tope.
    expect({ reserve, release, stock: a.stock, reserved: a.reserved }).toEqual({ reserve: 'OK', release: 'OK', stock: 52, reserved: 7 })
    expect(a.kardex).toBe(a.stock)
  })

  it('producto archivado (pState=-1) con reserva de mesa: no se vende por venta directa', async () => {
    await product('arch', 4)
    await exec(`UPDATE ${table('product_models')} SET "pState"=-1 WHERE "pId"='arch'`)
    const r = await sell([line('arch', 1)], 1000)
    const a = await invariants('arch')

    expect({ success: r.result.success, stock: a.stock }).toEqual({ success: false, stock: 4 })
  })

  it('desactivar / reactivar manageStock con mesa abierta: la reserva sigue al interruptor y cuadra', async () => {
    await product('toggle', 10)
    const { session } = await tables().open({ tableId: T1 }, actor)

    await tables().addItems({ sessionId: session.sessionId, items: [{ pId: 'toggle', quantity: 4 }] }, actor)
    expect(await invariants('toggle')).toMatchObject({ stock: 10, reserved: 4 })
    await L().resolvers.Mutation.updateManageStock(undefined, { input: { pId: 'toggle', manageStock: false } }, ctx)
    expect(await audit('toggle')).toMatchObject({ stock: 0, reserved: 0 })
    await L().resolvers.Mutation.updateManageStock(undefined, { input: { pId: 'toggle', manageStock: true } }, ctx)
    expect(await invariants('toggle')).toMatchObject({ stock: 10, reserved: 4 })
  })

  it('[RT-05-03] desactivar / reactivar manageStock con un PENDIENTE guardado: la reserva del pendiente se recompromete', async () => {
    await product('togglep', 10)
    await L().Pending(STORE).save({ id: 'order_toggle_0001', ticket: 'ESP-T1', itemCount: 1, total: '3000',
      snapshot: JSON.stringify({ products: [{ pId: 'togglep', pName: 'x', ProQuantity: 3, ProPrice: 1000 }], values: {} }) }, 'owner-1')
    expect(await audit('togglep')).toMatchObject({ reserved: 3 })
    await L().resolvers.Mutation.updateManageStock(undefined, { input: { pId: 'togglep', manageStock: false } }, ctx)
    await L().resolvers.Mutation.updateManageStock(undefined, { input: { pId: 'togglep', manageStock: true } }, ctx)
    const a = await invariants('togglep')

    expect({ stock: a.stock, reserved: a.reserved }).toEqual({ stock: 10, reserved: 3 })
  })

  it('R4: reactivar sin tabla pending_sales no falla; un error inesperado de la consulta se relanza (no se traga)', async () => {
    await product('r4', 5)
    const { SequelizeCashRepository } = require('../../cash_management/infrastructure/repositories/sequelize-cash.repository')
    const { InventoryLedger } = require('../infrastructure/reservations/inventory-ledger')
    const run = (wrap: (port: any) => any) => sandbox.db.connect().transaction(async (tx: never) =>
      await new InventoryLedger(wrap(new SequelizeCashRepository(STORE).bind(tx)), STORE).syncManagement({ unitType: 'PRODUCT', unitId: 'r4' }, true))

    // Tenant sin lista de espera: la tabla no existe → 0 comprometido, sin error.
    await expect(run(port => ({ ...port, query: port.query, exec: port.exec, table: (n: string) => n === 'pending_sales' ? port.table('pending_sales_missing') : port.table(n) }))).resolves.toBe(0)
    // Cualquier otro error de la consulta se propaga.
    await expect(run(port => ({ ...port, exec: port.exec, table: port.table,
      query: async (sql: string, params: unknown) => { if (/pending_sales"[\s\S]*"idStore"/.test(sql)) throw new Error('SQLITE_IOERR: disk I/O error')

 return await port.query(sql, params) } })))
      .rejects.toThrow('disk I/O error')
  })

  it('R5: restock publica solo tras el commit; un restock revertido no se anuncia', async () => {
    await product('r5', 5)
    const { StockService } = require('../service')
    const publish = jest.fn(async () => undefined)
    const svc = new StockService({ repository: new (L().StockRepo)(sandbox.db.tenant), publisher: { publish } })

    await expect(sandbox.db.connect().transaction(async (tx: never) => {
      await svc.restock('r5', 2, tx)
      expect(publish).not.toHaveBeenCalled()
      throw new Error('rollback')
    })).rejects.toThrow('rollback')
    expect(publish).not.toHaveBeenCalled()
    expect(await invariants('r5')).toMatchObject({ stock: 5 })
    await sandbox.db.connect().transaction(async (tx: never) => { await svc.restock('r5', 2, tx) })
    expect(publish).toHaveBeenCalledWith('stock.restock', { pId: 'r5', quantity: 2, remaining: 7 })
  })

  it('extra repetido en la misma línea de mesa: se reserva la cantidad total', async () => {
    await product('burger', 10)
    await sandbox.db.models.ProductExtra.schema(sandbox.db.tenant).create({ exPid: 'bacon', pId: 'burger', idStore: STORE, extraName: 'Tocineta', extraPrice: 100, exState: 1, stock: 3, manageStock: true } as never)
    const { session } = await tables().open({ tableId: T2 }, actor)
    const r = await code(tables().addItems({ sessionId: session.sessionId, items: [{ pId: 'burger', quantity: 1, extras: [{ exPid: 'bacon', quantity: 1 }, { exPid: 'bacon', quantity: 1 }] }] }, actor))
    const a = await audit('bacon', 'EXTRA')

    // Correcto: o se rechaza la línea, o se comprometen 2 tocinetas.
    expect(r === 'OK' ? a.reserved : 'rejected').toBe(r === 'OK' ? 2 : 'rejected')
  })

  it('cambio de cantidades en mesa: anular y volver a agregar mantiene reservado == consumo activo', async () => {
    await product('qtymesa', 10)
    const { session } = await tables().open({ tableId: T3 }, actor)
    const v1 = await tables().addItems({ sessionId: session.sessionId, items: [{ pId: 'qtymesa', quantity: 4 }] }, actor)
    const itemId = v1.items.find((i: { status: string }) => i.status === 'ACTIVE').itemId

    await tables().voidItem({ sessionId: session.sessionId, itemId, reason: 'cambio' }, actor)
    await tables().addItems({ sessionId: session.sessionId, items: [{ pId: 'qtymesa', quantity: 2 }] }, actor)
    expect(await invariants('qtymesa')).toMatchObject({ stock: 10, reserved: 2 })
    // Doble anulación del mismo ítem: no libera dos veces.
    expect(await code(tables().voidItem({ sessionId: session.sessionId, itemId, reason: 'otra vez' }, actor))).not.toBe('OK')
    expect(await invariants('qtymesa')).toMatchObject({ reserved: 2 })
  })

  // ───────────── Mesas con varios empleados ─────────────
  it('reservar en mesa y vender esas mismas unidades: el otro canal no las toma; cobrar la mesa dos veces no descuenta dos veces', async () => {
    await product('mesa', 8)
    const { session } = await tables().open({ tableId: T1 }, actor)

    await tables().addItems({ sessionId: session.sessionId, items: [{ pId: 'mesa', quantity: 6 }] }, waiter2)
    const direct = await sell([line('mesa', 3)], 3000)

    expect(direct.result.success).toBe(false)
    const charge = await sell([line('mesa', 6)], 6000, { tableId: T1, tableSessionId: session.sessionId })

    expect(charge.result.success).toBe(true)
    expect(await invariants('mesa')).toMatchObject({ stock: 2, reserved: 0 })
    // Segundo cierre con otra referencia (otro cajero): rechazado sin tocar stock.
    const again = await sell([line('mesa', 6)], 6000, { tableId: T1, tableSessionId: session.sessionId })

    expect(again.result.success).toBe(false)
    expect(await invariants('mesa')).toMatchObject({ stock: 2, reserved: 0 })
    // Cancelar una cuenta ya cerrada: rechazado.
    expect(await code(tables().cancel({ sessionId: session.sessionId, reason: 'x' }, actor, { canApprove: true }))).not.toBe('OK')
  })

  it('cancelar dos veces la misma cuenta: la segunda se rechaza y no quedan reservas huérfanas', async () => {
    await product('cancel2', 5)
    const { session } = await tables().open({ tableId: T2 }, actor)

    await tables().addItems({ sessionId: session.sessionId, items: [{ pId: 'cancel2', quantity: 2 }] }, actor)
    const results = await Promise.all([1, 2].map(() => code(tables().cancel({ sessionId: session.sessionId, reason: 'cliente se fue' }, actor, { canApprove: true }))))

    expect(results.filter(r => r === 'OK')).toHaveLength(1)
    expect(await invariants('cancel2')).toMatchObject({ stock: 5, reserved: 0 })
  })

  it('cambio de precio con la mesa abierta → PRICES_CHANGED; reprice → cobro OK', async () => {
    await product('precio', 10)
    const { session } = await tables().open({ tableId: T3 }, actor)

    await tables().addItems({ sessionId: session.sessionId, items: [{ pId: 'precio', quantity: 2 }] }, actor)
    await exec(`UPDATE ${table('product_models')} SET "ProPrice"=1500 WHERE "pId"='precio'`)
    const blocked = await sell([line('precio', 2)], 3000, { tableId: T3, tableSessionId: session.sessionId })

    expect(blocked.result.success).toBe(false)
    expect(JSON.stringify(blocked.result)).toMatch(/PRICES_CHANGED|precio/i)
    expect(await invariants('precio')).toMatchObject({ stock: 10, reserved: 2 })
    await tables().reprice({ sessionId: session.sessionId }, actor)
    const ok = await sell([line('precio', 2)], 3000, { tableId: T3, tableSessionId: session.sessionId })

    expect(ok.result.success).toBe(true)
    expect(await invariants('precio')).toMatchObject({ stock: 8, reserved: 0 })
  })

  it('cambio de impuesto con la mesa abierta → TAX_CHANGED; reprice → cobro OK', async () => {
    await product('imp', 10, true, { taxCode: 'IVA_19', priceIncludesTax: true })
    const { session } = await tables().open({ tableId: T1 }, actor)

    await tables().addItems({ sessionId: session.sessionId, items: [{ pId: 'imp', quantity: 1 }] }, actor)
    await exec(`UPDATE ${table('product_models')} SET "taxCode"='IVA_5' WHERE "pId"='imp'`)
    const blocked = await sell([line('imp', 1)], 1000, { tableId: T1, tableSessionId: session.sessionId })

    expect(blocked.result.success).toBe(false)
    expect(JSON.stringify(blocked.result)).toMatch(/TAX_CHANGED|impuesto/i)
    await tables().reprice({ sessionId: session.sessionId }, actor)
    const ok = await sell([line('imp', 1)], 1000, { tableId: T1, tableSessionId: session.sessionId })

    expect(ok.result.success).toBe(true)
    expect(await invariants('imp')).toMatchObject({ stock: 9, reserved: 0 })
  })

  // ───────────── Pendientes ─────────────
  it('pendiente: guardar, recuperar, modificar, eliminar; cancelar; cobrar — reservas siempre cuadran', async () => {
    await product('pend', 10)
    const P = L().Pending(STORE)
    const snap = (q: number) => JSON.stringify({ products: [{ pId: 'pend', pName: 'p', ProQuantity: q, ProPrice: 1000 }], values: {} })
    const saved = await P.save({ id: 'order_rt5_00001', ticket: 'ESP-R1', itemCount: 1, total: '4000', snapshot: snap(4) }, 'owner-1')

    expect(await invariants('pend')).toMatchObject({ reserved: 4 })
    await P.claim('order_rt5_00001', 'owner-1')
    await P.save({ id: 'order_rt5_00001', ticket: 'ESP-R1', itemCount: 1, total: '2000', snapshot: snap(2), expectedVersion: saved.version + 1 }, 'owner-1')
    expect(await invariants('pend')).toMatchObject({ reserved: 2 })
    // Versión vieja: conflicto, sin tocar reservas.
    expect(await code(P.save({ id: 'order_rt5_00001', ticket: 'ESP-R1', itemCount: 1, total: '9000', snapshot: snap(9), expectedVersion: saved.version }, 'owner-1'))).toBe('CONFLICT')
    expect(await invariants('pend')).toMatchObject({ reserved: 2 })
    expect(await P.remove('order_rt5_00001', 'owner-1')).toBe(true)
    expect(await invariants('pend')).toMatchObject({ reserved: 0, stock: 10 })

    await P.save({ id: 'order_rt5_00002', ticket: 'ESP-R2', itemCount: 1, total: '3000', snapshot: snap(3) }, 'owner-1')
    await P.setStatus('order_rt5_00002', 'CANCELLED', 'owner-1')
    expect(await invariants('pend')).toMatchObject({ reserved: 0 })
    // Re-guardar una orden cancelada no debe resucitar su reserva sin reactivarla.
    const resurrect = await code(P.save({ id: 'order_rt5_00002', ticket: 'ESP-R2', itemCount: 1, total: '3000', snapshot: snap(3) }, 'owner-1'))
    const afterResurrect = await audit('pend')

    expect({ resurrect, reserved: afterResurrect.reserved }).toEqual(resurrect === 'OK' ? { resurrect, reserved: 3 } : { resurrect, reserved: 0 })
    if (resurrect === 'OK') await P.setStatus('order_rt5_00002', 'CANCELLED', 'owner-1')

    await P.save({ id: 'order_rt5_00003', ticket: 'ESP-R3', itemCount: 1, total: '5000', snapshot: snap(5) }, 'owner-1')
    // Otro canal solo puede vender 5 de 10.
    expect((await sell([line('pend', 6)], 6000)).result.success).toBe(false)
    const charged = await sell([line('pend', 5)], 5000, { pendingSaleId: 'order_rt5_00003' })

    expect(charged.result.success).toBe(true)
    expect(await invariants('pend')).toMatchObject({ stock: 5, reserved: 0 })
    // Cobrar otra vez la misma orden: rechazado.
    expect((await sell([line('pend', 5)], 5000, { pendingSaleId: 'order_rt5_00003' })).result.success).toBe(false)
    expect(await code(P.remove('order_rt5_00003', 'owner-1'))).toBe('CLOSED')
    expect(await invariants('pend')).toMatchObject({ stock: 5, reserved: 0 })
  })

  it('pendiente cobrado con un carrito DISTINTO al guardado: no deja reservas huérfanas del snapshot', async () => {
    await product('pa', 10); await product('pb', 10)
    await L().Pending(STORE).save({ id: 'order_rt5_00004', ticket: 'ESP-R4', itemCount: 1, total: '3000',
      snapshot: JSON.stringify({ products: [{ pId: 'pa', pName: 'a', ProQuantity: 3, ProPrice: 1000 }], values: {} }) }, 'owner-1')
    const r = await sell([line('pb', 1)], 1000, { pendingSaleId: 'order_rt5_00004' })

    expect(r.result.success).toBe(true)
    expect(await invariants('pa')).toMatchObject({ stock: 10, reserved: 0 })
    expect(await invariants('pb')).toMatchObject({ stock: 9, reserved: 0 })
  })

  it('conciliación global al final: ningún producto gestionado descuadrado ni con reservado activo de sesiones cerradas', async () => {
    const recon = await require('../interfaces/graphql/resolvers/inventory-availability.resolver').inventoryAvailabilityResolvers.Query.stockReconciliation(undefined, {}, ctx)
    const orphan = await sql(`SELECT r."unitId", r."sessionId" FROM ${table('inventory_reservations')} r
      LEFT JOIN ${table('table_sessions')} s ON s."sessionId"=r."sessionId"
      LEFT JOIN ${table('pending_sales')} p ON p."id"=r."sessionId"
      WHERE r."status"='ACTIVE' AND COALESCE(s."status", p."status") NOT IN ('OPEN','PAYMENT_PENDING','PENDING','IN_PROGRESS')`)

    // Sin tolerancias: tras RT-05-01/02/03 ningún producto queda descuadrado.
    expect({ recon: recon.map((x: { pId: string }) => x.pId), orphan }).toEqual({ recon: [], orphan: [] })
  })
})
