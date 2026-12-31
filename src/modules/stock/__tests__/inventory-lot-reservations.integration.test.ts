/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/** Reservas reales por lote: cuentas de mesa y pedidos en espera contra existencias propias y de proveedor. */
const STORE = 'store-lot-holds-it'
const actor = { id: 'owner-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(180_000)

const PRICE = 1000
const tables = Array.from({ length: 8 }, (_, i) => `44444444-4444-4444-8444-44444444444${i}`)
const [T1, T2, T3] = tables

describe('Reservas por lote — integración SQLite', () => {
  const t = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const sql = async (query: string, replacements: Record<string, unknown> = {}) => await sandbox.db.connect().query(query, { replacements, type: 'SELECT' }) as Array<Record<string, any>>
  const exec = async (query: string, replacements: Record<string, unknown> = {}) => { await sandbox.db.connect().query(query, { replacements }) }
  const models = () => sandbox.db.models as Record<string, any>
  const tabs = () => {
    const { TableSessionService } = require('../../tables/application/table-sessions.service')
    const { SequelizeTableSessionRepository } = require('../../tables/infrastructure/repositories/sequelize-table-session.repository')
    const { SequelizeSessionCatalog } = require('../../tables/infrastructure/catalog/sequelize-session-catalog')

    return new TableSessionService(STORE, new SequelizeTableSessionRepository(STORE), new SequelizeSessionCatalog(STORE), { publish: () => undefined })
  }
  const waitlist = () => require('../../pending_sales/main/factories/pending-sales.factory').PendingSalesFactory(STORE)
  const inventory = () => require('../interfaces/graphql/resolvers/inventory-availability.resolver').inventoryAvailabilityResolvers
  const context = () => ({ restaurant: STORE, access: { idStore: STORE, isOwner: true, permissions: {} }, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })
  let seq = 0
  /** Diez de la casa y cinco de un proveedor, con el lote comprado en `expiresAt`. */
  const mixed = async (expiresAt: string | null = null) => {
    const pId = `prod-${++seq}`

    await models().Product.schema(sandbox.db.tenant).create({ pId, idStore: STORE, pName: `Arepa ${seq}`, pCode: `A${seq}`, pState: 1, sTateLogistic: 1, ProPrice: PRICE, stock: 15, manageStock: true })
    const { SequelizeInventoryLotModel } = require('../infrastructure/db/sequelize/models/sequelize-inventory-lot.models')
    const base = { idStore: STORE, unitType: 'PRODUCT', unitId: pId, blockedQty: 0 }

    await SequelizeInventoryLotModel.schema(sandbox.db.tenant).bulkCreate([
      { ...base, id: `own-${seq}`, origin: 'PRODUCTION', qtyInitial: 10, qtyOnHand: 10, receivedAtMs: 1000 },
      { ...base, id: `buy-${seq}`, origin: 'PURCHASE', thirdPartyId: 'andina', qtyInitial: 5, qtyOnHand: 5, receivedAtMs: 2000, expiresAt }
    ])

    return { pId, own: `own-${seq}`, buy: `buy-${seq}` }
  }
  const lots = async (pId: string) => (await sql(`SELECT "qtyOnHand" FROM ${t('inventory_lots')} WHERE "unitId"=:pId ORDER BY "receivedAtMs"`, { pId })).map(row => row.qtyOnHand)
  const stock = async (pId: string) => Number((await sql(`SELECT "stock" FROM ${t('product_models')} WHERE "pId"=:pId`, { pId }))[0].stock)
  /** Asignado vivo por lote: [propio, comprado]. */
  const held = async (p: { pId: string, own: string, buy: string }, sessionId?: string) => {
    const rows = await sql(`SELECT a."lotId",SUM(a."qty") AS "qty" FROM ${t('inventory_lot_allocations')} a JOIN ${t('inventory_reservations')} r ON r."reservationId"=a."reservationId"
      WHERE r."status"='ACTIVE' AND a."unitId"=:pId ${sessionId ? 'AND r."sessionId"=:sessionId' : ''} GROUP BY a."lotId"`, { pId: p.pId, sessionId })

    return [p.own, p.buy].map(id => Number(rows.find(row => row.lotId === id)?.qty ?? 0))
  }
  /** Invariantes: Σ lotes = existencia; por lote asignado + apartado ≤ existencia; lo asignado = lo reservado. */
  const reconciled = async (pId: string) => {
    const [row] = await sql(`SELECT (SELECT SUM("qtyOnHand") FROM ${t('inventory_lots')} WHERE "unitId"=:pId) AS "lots",
      (SELECT COUNT(l."id") FROM ${t('inventory_lots')} l WHERE l."unitId"=:pId AND (l."qtyOnHand"<0 OR l."blockedQty"+(SELECT COALESCE(SUM(a."qty"),0) FROM ${t('inventory_lot_allocations')} a JOIN ${t('inventory_reservations')} r
        ON r."reservationId"=a."reservationId" AND r."status"='ACTIVE' WHERE a."lotId"=l."id")>l."qtyOnHand")) AS "over",
      (SELECT COALESCE(SUM("quantity"-"consumedQty"-"releasedQty"),0) FROM ${t('inventory_reservations')} WHERE "unitId"=:pId AND "status"='ACTIVE' AND "sourceType"<>'LOT_HOLD') AS "reserved",
      (SELECT COALESCE(SUM(a."qty"),0) FROM ${t('inventory_lot_allocations')} a JOIN ${t('inventory_reservations')} r ON r."reservationId"=a."reservationId" AND r."status"='ACTIVE' WHERE a."unitId"=:pId) AS "allocated"`, { pId })

    expect(row).toMatchObject({ lots: await stock(pId), over: 0 })
    expect(row.allocated).toBe(row.reserved)
  }
  const open = async (tableId: string, pId: string, quantity: number, stockOrigin?: string) => {
    const { session } = await tabs().open({ tableId }, actor)

    return await tabs().addItems({ sessionId: session.sessionId, items: [{ pId, quantity, stockOrigin }] }, actor)
  }
  const clear = async () => {
    for (const row of await sql(`SELECT "sessionId" FROM ${t('table_sessions')} WHERE "status" IN ('OPEN','PAYMENT_PENDING')`)) await tabs().cancel({ sessionId: row.sessionId, reason: 'Fin' }, actor, { canApprove: true })
  }

  type Line = { pId: string, quantity: number, stockOrigin?: string }
  const sell = async (pId: string, quantity: number, extra: Record<string, unknown> = {}, stockOrigin?: string, ref?: string) => await sellLines([{ pId, quantity, stockOrigin }], extra, ref)
  const sellLines = async (lines: Line[], extra: Record<string, unknown> = {}, ref = `V-${++seq}`) => {
    const { RegisterSaleFactory } = require('../../status_order/main/factories/register-sale.factory')
    const { tableSessionSettlement } = require('../../tables/main/factories/table-sessions.factory')
    const { pendingSaleSettlement } = require('../../pending_sales/main/factories/pending-sales.factory')
    const command = {
      input: lines.map(({ pId, quantity, stockOrigin }, index) => ({ pId, cantProducts: quantity, refCodePid: `r-${ref}-${index}`, shoppingCartRefCode: `c-${ref}`, ProPrice: PRICE, comments: '', dataOptional: [], dataExtra: [], stockOrigin })),
      pCodeRef: ref, shoppingCartRefCode: `c-${ref}`, totalProductsPrice: PRICE * lines.reduce((sum, line) => sum + line.quantity, 0), change: 0, valueDelivery: 0, tip: 0, ...extra
    }

    return await RegisterSaleFactory({
      idStore: STORE, financialEnabled: false, cashActor: () => { throw new Error('not used') }, command, publish: async () => undefined,
      tableSessions: () => tableSessionSettlement(STORE), pendingSales: () => pendingSaleSettlement(STORE), publishTableSale: async () => undefined
    }).execute(command, { userId: actor.id })
  }
  const park = async (id: string, pId: string, quantity: number, stockOrigin?: string) => await parkLines(id, [{ pId, quantity, stockOrigin }])
  const parkLines = async (id: string, lines: Line[]) => await waitlist().save({
    id, ticket: 'ESP-' + id.slice(-3).toUpperCase(), itemCount: lines.length, total: String(PRICE * lines.reduce((sum, line) => sum + line.quantity, 0)),
    snapshot: JSON.stringify({ products: lines.map(({ pId, quantity, stockOrigin }) => ({ pId, ProQuantity: quantity, ProPrice: PRICE, stockOrigin })), values: {} })
  }, 'cashier-1')
  const waste = async (p: { pId: string }, targetStock: number, lotId: string) => await inventory().Mutation.adjustInventoryStock(null, { input: { unitType: 'PRODUCT', unitId: p.pId, targetStock, reason: 'Merma', lotId, allowShortage: true } }, context())
  /** Plato cuya receta gasta una unidad del producto. */
  const plateOf = async (pId: string) => {
    const plate = `plate-${++seq}`

    await models().Product.schema(sandbox.db.tenant).create({ pId: plate, idStore: STORE, pName: `Plato ${seq}`, pCode: `PL${seq}`, pState: 1, sTateLogistic: 1, ProPrice: PRICE, stock: 0, manageStock: false })
    const { SequelizeRecipeRepository } = require('@modules/recipes/infrastructure/recipe.repository')

    await new SequelizeRecipeRepository(STORE).save(plate, [{ ingredientId: pId, qty: 1 }], actor.id)

    return plate
  }
  /** Entran unidades propias directamente a su lote. */
  const produceMore = async (p: { pId: string, own: string }, units: number) => {
    await exec(`UPDATE ${t('product_models')} SET "stock"="stock" + :units WHERE "pId"=:id`, { id: p.pId, units })
    await exec(`UPDATE ${t('inventory_lots')} SET "qtyOnHand"="qtyOnHand" + :units WHERE "id"=:id`, { id: p.own, units })
  }
  /** Una sola unidad propia (la más antigua) y cinco del proveedor. */
  const scarce = async () => {
    const p = await mixed()

    await exec(`UPDATE ${t('product_models')} SET "stock"=6 WHERE "pId"=:id`, { id: p.pId })
    await exec(`UPDATE ${t('inventory_lots')} SET "qtyOnHand"=1 WHERE "id"=:id`, { id: p.own })

    return p
  }

  beforeAll(async () => {
    await sandbox.setup()
    const now = new Date().toISOString()

    for (const [index, tableId] of tables.entries()) {
      await exec(`INSERT INTO ${t('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt") VALUES (:tableId,:name,4,'Salón',1,:now,:now)`, { tableId, name: `Mesa ${index + 1}`, now })
    }
  })
  afterEach(clear)
  afterAll(async () => { await sandbox.teardown() })

  it('varias cuentas abiertas: cada una tiene sus lotes y una venta directa no los toca', async () => {
    const p = await mixed()
    const one = await open(T1, p.pId, 8)
    const two = await open(T2, p.pId, 4)

    expect(await held(p, one.session.sessionId)).toEqual([8, 0])
    expect(await held(p, two.session.sessionId)).toEqual([2, 2])
    expect(await sell(p.pId, 3)).toMatchObject({ success: true })
    // Las tres libres eran del proveedor: las propias ya estaban asignadas.
    expect(await lots(p.pId)).toEqual([10, 2])
    expect(await sell(p.pId, 1)).toMatchObject({ success: false })
    await reconciled(p.pId)
    // Cobrar la segunda cuenta saca justo lo suyo.
    expect(await sell(p.pId, 4, { tableId: T2, tableSessionId: two.session.sessionId })).toMatchObject({ success: true })
    expect(await lots(p.pId)).toEqual([8, 0])
    expect(await held(p, one.session.sessionId)).toEqual([8, 0])
    await reconciled(p.pId)
  })

  it('modificar, anular y cancelar libera sus lotes', async () => {
    const p = await mixed()
    const tab = await open(T1, p.pId, 9)
    const more = await tabs().addItems({ sessionId: tab.session.sessionId, items: [{ pId: p.pId, quantity: 3 }] }, actor)

    expect(await held(p)).toEqual([10, 2])
    await tabs().voidItem({ sessionId: tab.session.sessionId, itemId: more.items[0].itemId, reason: 'Se arrepintió' }, actor)
    expect(await held(p)).toEqual([1, 2])
    await reconciled(p.pId)
    await clear()
    expect(await held(p)).toEqual([0, 0])
    expect(await lots(p.pId)).toEqual([10, 5])
  })

  it('pasar la cuenta a otra mesa o separar productos conserva su asignación', async () => {
    const p = await mixed()
    const tab = await open(T1, p.pId, 2, 'GROUP:SUPPLIER')
    const more = await tabs().addItems({ sessionId: tab.session.sessionId, items: [{ pId: p.pId, quantity: 3 }] }, actor)
    const own = more.items.find((item: { quantity: number }) => item.quantity === 3)

    await tabs().transfer({ sessionId: tab.session.sessionId, toTableId: T2 }, actor)
    expect(await held(p, tab.session.sessionId)).toEqual([3, 2])
    await tabs().moveItems({ sessionId: tab.session.sessionId, itemIds: [own.itemId], toTableId: T3 }, actor)
    expect(await held(p, tab.session.sessionId)).toEqual([0, 2])
    expect(await held(p)).toEqual([3, 2])
    await reconciled(p.pId)
  })

  it('elegir el origen: por grupo, proveedor o lote; desplaza lo automático, nunca otra elección', async () => {
    const p = await mixed()
    const auto = await open(T1, p.pId, 10)

    expect(await held(p, auto.session.sessionId)).toEqual([10, 0])
    const chosen = await open(T2, p.pId, 4, 'GROUP:OWN')

    expect(await held(p, chosen.session.sessionId)).toEqual([4, 0])
    expect(await held(p, auto.session.sessionId)).toEqual([6, 4])
    // Queda una unidad libre (del proveedor); las cuatro elegidas no se pueden desplazar.
    expect(await sell(p.pId, 1, {}, `LOT:${p.own}`)).toMatchObject({ success: true })
    expect(await lots(p.pId)).toEqual([9, 5])
    expect(await held(p, chosen.session.sessionId)).toEqual([4, 0])
    expect(await held(p, auto.session.sessionId)).toEqual([5, 5])
    await reconciled(p.pId)
    const q = await mixed()

    expect(await sell(q.pId, 5, {}, 'SUPPLIER:andina')).toMatchObject({ success: true })
    expect(await lots(q.pId)).toEqual([10, 0])
    expect(await sell(q.pId, 1, {}, 'SUPPLIER:andina')).toMatchObject({ success: false, message: 'El origen elegido no tiene unidades disponibles de este producto' })
    expect(await sell(q.pId, 1, {}, 'cualquier cosa')).toMatchObject({ success: false })
    expect(await stock(q.pId)).toBe(10)
  })

  it('una elección que el origen no cubre no crea reserva', async () => {
    const p = await mixed()

    await expect(open(T1, p.pId, 6, 'GROUP:SUPPLIER')).rejects.toMatchObject({ code: 'TABLE_STOCK_UNAVAILABLE', message: 'El origen elegido solo tiene 5 unidades' })
    expect(await held(p)).toEqual([0, 0])
    await expect(park('order_lot_bad', p.pId, 6, 'GROUP:SUPPLIER')).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' })
    await reconciled(p.pId)
  })

  it('pedido en espera: aparta el origen elegido, se puede editar y se cobra de ahí', async () => {
    const p = await mixed()

    await park('order_lot_0001', p.pId, 3, 'GROUP:SUPPLIER')
    expect(await held(p)).toEqual([0, 3])
    await park('order_lot_0001', p.pId, 2, 'GROUP:SUPPLIER')
    expect(await held(p)).toEqual([0, 2])
    await waitlist().claim('order_lot_0001', 'cashier-1')
    // Retomarlo no suelta sus unidades: nadie más puede venderlas mientras se cobra.
    expect(await held(p)).toEqual([0, 2])
    expect(await sell(p.pId, 2, { pendingSaleId: 'order_lot_0001' }, 'GROUP:SUPPLIER')).toMatchObject({ success: true })
    expect(await lots(p.pId)).toEqual([10, 3])
    await reconciled(p.pId)
  })

  it('cuentas simultáneas por las mismas unidades: nunca se asigna más de lo que hay', async () => {
    const p = await mixed()
    const results = await Promise.allSettled(tables.map(async tableId => await open(tableId, p.pId, 3)))

    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(5)
    expect(await held(p)).toEqual([10, 5])
    await reconciled(p.pId)
    // Cobros, anulación y venta directa a la vez.
    const sessions = await sql(`SELECT DISTINCT r."sessionId",r."tableId" FROM ${t('inventory_reservations')} r WHERE r."unitId"=:pId AND r."status"='ACTIVE'`, { pId: p.pId })
    const [a, b, c] = sessions
    const outcome = await Promise.all([
      sell(p.pId, 3, { tableId: a.tableId, tableSessionId: a.sessionId }), sell(p.pId, 3, { tableId: b.tableId, tableSessionId: b.sessionId }),
      tabs().cancel({ sessionId: c.sessionId, reason: 'Se fueron' }, actor, { canApprove: true }), sell(p.pId, 1)
    ])

    expect(outcome[0]).toMatchObject({ success: true })
    expect(outcome[1]).toMatchObject({ success: true })
    expect(await stock(p.pId)).toBe(9 - (outcome[3].success ? 1 : 0))
    await reconciled(p.pId)
  })

  it('un cobro que falla a mitad deja la reserva y sus lotes como estaban; el reintento no duplica', async () => {
    const p = await mixed()
    const tab = await open(T1, p.pId, 4, 'GROUP:SUPPLIER')
    const charge = { tableId: T1, tableSessionId: tab.session.sessionId }

    expect(await sell(p.pId, 4, { ...charge, totalProductsPrice: 1 })).toMatchObject({ success: false })
    expect(await held(p)).toEqual([0, 4])
    expect(await sell(p.pId, 4, charge, undefined, 'RETRY')).toMatchObject({ success: true })
    await sell(p.pId, 4, charge, undefined, 'RETRY')
    expect(await lots(p.pId)).toEqual([10, 1])
    await reconciled(p.pId)
  })

  it('merma aprobada de lo asignado: la cuenta pasa a otro lote y, si no alcanza, queda corta sin negativos', async () => {
    const p = await mixed()
    const tab = await open(T1, p.pId, 10)
    const adjust = async (targetStock: number, lotId: string) => await inventory().Mutation.adjustInventoryStock(null, { input: { unitType: 'PRODUCT', unitId: p.pId, targetStock, reason: 'Merma', lotId, allowShortage: true } }, context())

    expect(await adjust(10, p.own)).toMatchObject({ success: true })
    expect(await held(p, tab.session.sessionId)).toEqual([5, 5])
    await reconciled(p.pId)
    const [{ n }] = await sql(`SELECT COUNT("id") AS "n" FROM ${t('inventory_lots')} WHERE "unitId"=:pId AND "qtyOnHand"<0`, { pId: p.pId })

    expect(n).toBe(0)
  })

  it('vencidos: no se venden ni se apartan, salen como merma y la cuenta que ya los tenía los cobra', async () => {
    const p = await mixed('2099-01-01')
    const tab = await open(T1, p.pId, 2, 'GROUP:SUPPLIER')

    await exec(`UPDATE ${t('inventory_lots')} SET "expiresAt"='2020-01-01' WHERE "id"=:id`, { id: p.buy })
    // 15 − 2 de la cuenta − 3 vencidas = 10.
    expect(await sell(p.pId, 11)).toMatchObject({ success: false })
    expect(await sell(p.pId, 1, {}, `LOT:${p.buy}`)).toMatchObject({ success: false })
    await expect(open(T2, p.pId, 11)).rejects.toMatchObject({ code: 'TABLE_STOCK_UNAVAILABLE' })
    const { expireStoreLots } = require('../infrastructure/lots/lot-expiry')

    expect(await expireStoreLots(STORE)).toBe(1)
    const view = await inventory().Query.inventoryLots(null, { unitId: p.pId }, context())

    expect(view).toMatchObject({ onHand: 15, blocked: 3, reserved: 2 })
    expect(view.lots[1]).toMatchObject({ expired: true, blockedQty: 3, availableQty: 0, blockReason: 'Venció el 2020-01-01' })
    expect(await inventory().Mutation.holdInventoryLot(null, { input: { lotId: p.buy, blockedQty: 0 } }, context())).toMatchObject({ success: false, code: 'INVENTORY_LOT_EXPIRED' })
    expect(await sell(p.pId, 2, { tableId: T1, tableSessionId: tab.session.sessionId })).toMatchObject({ success: true })
    expect(await lots(p.pId)).toEqual([10, 3])
    expect(await inventory().Mutation.adjustInventoryStock(null, { input: { unitType: 'PRODUCT', unitId: p.pId, targetStock: 10, reason: 'Vencido', lotId: p.buy } }, context())).toMatchObject({ success: true })
    expect(await lots(p.pId)).toEqual([10, 0])
    expect(await sell(p.pId, 10)).toMatchObject({ success: true })
    await reconciled(p.pId)
  })

  it('un lote que vence hoy todavía se vende', async () => {
    const p = await mixed()
    const { storeToday } = require('../infrastructure/lots/store-today')

    await exec(`UPDATE ${t('inventory_lots')} SET "expiresAt"=:today WHERE "id"=:id`, { id: p.buy, today: await storeToday(STORE) })
    // También se asigna a una cuenta: 10 propias y 2 de las que vencen hoy.
    const tab = await open(T1, p.pId, 12)

    expect(await held(p, tab.session.sessionId)).toEqual([10, 2])
    await clear()
    expect(await sell(p.pId, 15)).toMatchObject({ success: true })
  })

  it('lo vencido que suelta una cuenta no pasa a otra que quedó corta', async () => {
    const p = await mixed()
    const one = await open(T1, p.pId, 5, 'GROUP:SUPPLIER')
    const two = await open(T2, p.pId, 10)

    expect(await waste(p, 12, p.own)).toMatchObject({ success: true })
    expect(await held(p, two.session.sessionId)).toEqual([7, 0])
    await exec(`UPDATE ${t('inventory_lots')} SET "expiresAt"='2020-01-01' WHERE "id"=:id`, { id: p.buy })
    await tabs().cancel({ sessionId: one.session.sessionId, reason: 'Fin' }, actor, { canApprove: true })
    expect(await held(p, two.session.sessionId)).toEqual([7, 0])
  })

  it('el orden del carrito no decide: el lote elegido en una línea no lo gasta la receta de otra', async () => {
    for (const reversed of [false, true]) {
      const p = await scarce()
      const plate = await plateOf(p.pId)
      const lines = [{ pId: plate, quantity: 1 }, { pId: p.pId, quantity: 1, stockOrigin: `LOT:${p.own}` }]

      expect(await sellLines(reversed ? [...lines].reverse() : lines)).toMatchObject({ success: true })
      expect(await lots(p.pId)).toEqual([0, 4])
      await reconciled(p.pId)
      // Pedido en espera con las mismas líneas: la receta tenía asignada otra unidad y tampoco toma la elegida.
      const q = await scarce()
      const other = await plateOf(q.pId)
      const parked = [{ pId: other, quantity: 1 }, { pId: q.pId, quantity: 1, stockOrigin: `LOT:${q.own}` }]
      const id = `order_lot_1${reversed ? 'r' : 'd'}00`

      await parkLines(id, reversed ? [...parked].reverse() : parked)
      await waitlist().claim(id, 'cashier-1')
      expect(await sellLines(reversed ? [...parked].reverse() : parked, { pendingSaleId: id })).toMatchObject({ success: true })
      expect(await lots(q.pId)).toEqual([0, 4])
      await reconciled(q.pId)
    }
  })

  it('reservar: un lote concreto se fija antes que «cualquiera de los propios», en cualquier orden', async () => {
    const p = await mixed()
    const { SequelizeInventoryLotModel } = require('../infrastructure/db/sequelize/models/sequelize-inventory-lot.models')

    await SequelizeInventoryLotModel.schema(sandbox.db.tenant).create({ id: `${p.own}-b`, idStore: STORE, unitType: 'PRODUCT', unitId: p.pId, blockedQty: 0, origin: 'PRODUCTION', qtyInitial: 3, qtyOnHand: 3, receivedAtMs: 1500 })
    await exec(`UPDATE ${t('product_models')} SET "stock"=18 WHERE "pId"=:id`, { id: p.pId })
    const { session } = await tabs().open({ tableId: T1 }, actor)

    await tabs().addItems({ sessionId: session.sessionId, items: [{ pId: p.pId, quantity: 3, stockOrigin: 'GROUP:OWN' }, { pId: p.pId, quantity: 10, stockOrigin: `LOT:${p.own}` }] }, actor)
    expect(await held(p)).toEqual([10, 0])
    await reconciled(p.pId)
  })

  it('pedido en espera cuyo lote elegido sufrió merma: se cobra con las unidades que ya tenía asignadas, y solo con esas', async () => {
    const p = await scarce()

    await park('order_lot_0701', p.pId, 1, `LOT:${p.own}`)
    expect(await waste(p, 5, p.own)).toMatchObject({ success: true })
    expect(await held(p)).toEqual([0, 1])
    await waitlist().claim('order_lot_0701', 'cashier-1')
    // Pedir más de lo que la cuenta tenía asignado no autoriza a tomar otro lote.
    expect(await sell(p.pId, 2, { pendingSaleId: 'order_lot_0701' }, `LOT:${p.own}`)).toMatchObject({ success: false, message: 'El lote elegido no tiene unidades disponibles de este producto' })
    // Lo asignado a otra línea del mismo cobro tampoco cuenta como sustituto.
    expect(await sellLines([{ pId: p.pId, quantity: 1, stockOrigin: `LOT:${p.own}` }, { pId: p.pId, quantity: 1 }], { pendingSaleId: 'order_lot_0701' })).toMatchObject({ success: false })
    // Una venta sin reserva previa sigue siendo estricta.
    expect(await sell(p.pId, 1, {}, `LOT:${p.own}`)).toMatchObject({ success: false })
    expect(await sell(p.pId, 1, { pendingSaleId: 'order_lot_0701' }, `LOT:${p.own}`)).toMatchObject({ success: true })
    expect(await lots(p.pId)).toEqual([0, 4])
    await reconciled(p.pId)
  })

  it('automático → elegido al cobrar: lo asignado a otro lote no cubre lo que se acaba de elegir', async () => {
    const p = await scarce() // Una propia y cinco del proveedor.

    await park('order_lot_0801', p.pId, 3)
    expect(await held(p)).toEqual([1, 2])
    await waitlist().claim('order_lot_0801', 'cashier-1')
    // De la propia solo hay una: las dos que tenía del proveedor no son lo que el cajero acaba de elegir.
    expect(await sell(p.pId, 3, { pendingSaleId: 'order_lot_0801' }, `LOT:${p.own}`)).toMatchObject({ success: false, message: 'El lote elegido solo tiene 1 unidad' })
    expect(await lots(p.pId)).toEqual([1, 5])
    expect(await sell(p.pId, 3, { pendingSaleId: 'order_lot_0801' }, `LOT:${p.buy}`)).toMatchObject({ success: true })
    expect(await lots(p.pId)).toEqual([1, 2])
    await reconciled(p.pId)
  })

  it('automático → elegido y con más unidades: rechaza aunque lo asignado más lo libre sume', async () => {
    const p = await mixed()

    await exec(`UPDATE ${t('product_models')} SET "stock"=8 WHERE "pId"=:id`, { id: p.pId })
    await exec(`UPDATE ${t('inventory_lots')} SET "qtyOnHand"=5 WHERE "id"=:id`, { id: p.own })
    await exec(`UPDATE ${t('inventory_lots')} SET "qtyOnHand"=3 WHERE "id"=:id`, { id: p.buy })
    await park('order_lot_0802', p.pId, 2)
    expect(await held(p)).toEqual([2, 0])
    await waitlist().claim('order_lot_0802', 'cashier-1')
    expect(await sell(p.pId, 5, { pendingSaleId: 'order_lot_0802' }, `LOT:${p.buy}`)).toMatchObject({ success: false })
    expect(await lots(p.pId)).toEqual([5, 3])
    expect(await sell(p.pId, 3, { pendingSaleId: 'order_lot_0802' }, `LOT:${p.buy}`)).toMatchObject({ success: true })
    expect(await lots(p.pId)).toEqual([5, 0])
    await reconciled(p.pId)
  })

  it('volver a guardar un pedido cuyo lote elegido sufrió merma conserva sus unidades, no más', async () => {
    const p = await scarce()

    await park('order_lot_0803', p.pId, 1, `LOT:${p.own}`)
    expect(await waste(p, 5, p.own)).toMatchObject({ success: true })
    await waitlist().claim('order_lot_0803', 'cashier-1')
    await park('order_lot_0803', p.pId, 1, `LOT:${p.own}`)
    expect(await held(p)).toEqual([0, 1])
    await waitlist().claim('order_lot_0803', 'cashier-1')
    await expect(park('order_lot_0803', p.pId, 2, `LOT:${p.own}`)).rejects.toThrow('El lote elegido')
    expect(await held(p)).toEqual([0, 1])
    await reconciled(p.pId)
  })

  it('lo vencido no se elige: ni al reservar ni desplazando lo automático de otra mesa', async () => {
    const p = await mixed('2099-01-01')

    await open(T1, p.pId, 13)
    expect(await held(p)).toEqual([10, 3])
    await exec(`UPDATE ${t('inventory_lots')} SET "expiresAt"='2020-01-01' WHERE "id"=:id`, { id: p.buy })
    // El resto del lote (2) queda apartado; las 3 de la mesa 1 siguen siendo suyas.
    await produceMore(p, 3)
    await expect(open(T2, p.pId, 3, `LOT:${p.buy}`)).rejects.toThrow('El lote elegido')
    expect(await sell(p.pId, 3, {}, 'GROUP:SUPPLIER')).toMatchObject({ success: false })
    await clear()
    expect(await sell(p.pId, 1, {}, `LOT:${p.buy}`)).toMatchObject({ success: false })
    await reconciled(p.pId)
  })

  it('volver a guardar un pedido con unidades que vencieron las conserva; lo que aumenta sale de lo vigente', async () => {
    const p = await mixed('2099-01-01')

    await park('order_lot_0901', p.pId, 2, `LOT:${p.buy}`)
    await park('order_lot_0902', p.pId, 12)
    expect(await held(p, 'order_lot_0902')).toEqual([10, 2])
    await exec(`UPDATE ${t('inventory_lots')} SET "expiresAt"='2020-01-01' WHERE "id"=:id`, { id: p.buy })
    // Sin unidades vigentes libres: guardar igual no falla.
    for (const [order, quantity, origin, expected] of [['order_lot_0901', 2, `LOT:${p.buy}`, [0, 2]], ['order_lot_0902', 12, undefined, [10, 2]]] as const) {
      await waitlist().claim(order, 'cashier-1')
      await park(order, p.pId, quantity, origin)
      expect(await held(p, order)).toEqual(expected)
      await reconciled(p.pId)
    }
    await waitlist().claim('order_lot_0902', 'cashier-1')
    await expect(park('order_lot_0902', p.pId, 13)).rejects.toThrow()
    expect(await held(p, 'order_lot_0902')).toEqual([10, 2])
    await produceMore(p, 1)
    await park('order_lot_0902', p.pId, 13)
    expect((await held(p, 'order_lot_0902'))[1]).toBe(2)
    // Al bajar la cantidad, lo vencido que suelta queda apartado y no vuelve a la venta.
    await waitlist().claim('order_lot_0901', 'cashier-1')
    await park('order_lot_0901', p.pId, 1, `LOT:${p.buy}`)
    expect(await held(p, 'order_lot_0901')).toEqual([0, 1])
    const [lot] = await sql(`SELECT "blockedQty" FROM ${t('inventory_lots')} WHERE "id"=:id`, { id: p.buy })

    expect(lot.blockedQty).toBe(2)
    await reconciled(p.pId)
  })

  describe('un pedido conserva sus unidades y no vende lo que no se puede vender', () => {
    /** Conteo 3, propio 4 y proveedor 3, en ese orden de entrada. */
    const three = async () => {
      const p = await mixed()

      await exec(`UPDATE ${t('product_models')} SET "stock"=10 WHERE "pId"=:id`, { id: p.pId })
      await exec(`UPDATE ${t('inventory_lots')} SET "qtyOnHand"=4 WHERE "id"=:id`, { id: p.own })
      await exec(`UPDATE ${t('inventory_lots')} SET "qtyOnHand"=3 WHERE "id"=:id`, { id: p.buy })
      const { SequelizeInventoryLotModel } = require('../infrastructure/db/sequelize/models/sequelize-inventory-lot.models')

      await SequelizeInventoryLotModel.schema(sandbox.db.tenant).create({ id: `cnt-${p.pId}`, idStore: STORE, unitType: 'PRODUCT', unitId: p.pId, blockedQty: 0, origin: 'COUNT', qtyInitial: 3, qtyOnHand: 3, receivedAtMs: 500 })

      return p
    }
    const orders = <T>(items: T[]): T[][] => items.length < 2 ? [items] : items.flatMap((item, index) => orders([...items.slice(0, index), ...items.slice(index + 1)]).map(rest => [item, ...rest]))
    const row = async (id: string) => (await sql(`SELECT "qtyOnHand","blockedQty" FROM ${t('inventory_lots')} WHERE "id"=:id`, { id }))[0]
    const expireLot = async (id: string) => { await exec(`UPDATE ${t('inventory_lots')} SET "expiresAt"='2020-01-01' WHERE "id"=:id`, { id }) }

    it.each([
      ['dos líneas, lote', (p: any) => [[3, `LOT:${p.own}`], [3, `LOT:${p.buy}`]], 1],
      ['dos líneas, grupo', (p: any) => [[3, 'GROUP:OWN'], [3, `LOT:${p.buy}`]], 1],
      ['tres líneas', (p: any) => [[2, `LOT:${p.own}`], [3, `LOT:${p.buy}`], [1, undefined]], 1],
      ['tres líneas, dos del lote perdido', (p: any) => [[3, 'GROUP:OWN'], [2, `LOT:${p.buy}`], [1, 'SUPPLIER:andina']], 1]
    ] as Array<[string, (p: any) => Array<[number, string | undefined]>, number]>)('merma del lote de una línea: el pedido se cobra en cualquier orden — %s', async (_, cart, ownLeft) => {
      const count = orders(cart({ own: '', buy: '' })).length

      for (let index = 0; index < count; index++) {
        const p = await three()
        const lines = cart(p).map(([quantity, stockOrigin]) => ({ pId: p.pId, quantity, stockOrigin }))
        const id = `order_mv_x${seq.toString(36).padStart(2, '0')}`

        await parkLines(id, lines)
        expect(await waste(p, 7, p.buy)).toMatchObject({ success: true })
        expect(await sellLines(orders(lines)[index], { pendingSaleId: id })).toMatchObject({ success: true })
        expect(await lots(p.pId)).toEqual([0, ownLeft, 0])
        await reconciled(p.pId)
      }
    })

    it('lo que una merma pasó a un lote que después venció se conserva al volver a guardar, y se cobra', async () => {
      const p = await mixed('2099-01-01')

      await exec(`UPDATE ${t('product_models')} SET "stock"=8 WHERE "pId"=:id`, { id: p.pId })
      await exec(`UPDATE ${t('inventory_lots')} SET "qtyOnHand"=3 WHERE "id"=:id`, { id: p.own })
      await park('order_mv_keep', p.pId, 3, `LOT:${p.own}`)
      expect(await waste(p, 5, p.own)).toMatchObject({ success: true })
      expect(await held(p)).toEqual([0, 3])
      await expireLot(p.buy)
      for (let round = 0; round < 2; round++) {
        await waitlist().claim('order_mv_keep', 'cashier-1')
        await park('order_mv_keep', p.pId, 3, `LOT:${p.own}`)
        expect(await held(p)).toEqual([0, 3])
        expect(await row(p.buy)).toEqual({ qtyOnHand: 5, blockedQty: 2 })
        await reconciled(p.pId)
      }
      await waitlist().claim('order_mv_keep', 'cashier-1')
      expect(await sell(p.pId, 3, { pendingSaleId: 'order_mv_keep' }, `LOT:${p.own}`)).toMatchObject({ success: true })
      expect(await lots(p.pId)).toEqual([0, 2])
      await reconciled(p.pId)
    })

    it('lo movido no le quita a otra línea lo vencido que esa línea tenía elegido', async () => {
      const p = await mixed('2099-01-01')

      await exec(`UPDATE ${t('product_models')} SET "stock"=8 WHERE "pId"=:id`, { id: p.pId })
      await exec(`UPDATE ${t('inventory_lots')} SET "qtyOnHand"=3 WHERE "id"=:id`, { id: p.own })
      const lines = [{ pId: p.pId, quantity: 2, stockOrigin: `LOT:${p.own}` }, { pId: p.pId, quantity: 3, stockOrigin: 'GROUP:SUPPLIER' }]

      await parkLines('order_mv_two', lines)
      expect(await waste(p, 5, p.own)).toMatchObject({ success: true })
      await expireLot(p.buy)
      await waitlist().claim('order_mv_two', 'cashier-1')
      await parkLines('order_mv_two', lines)
      expect(await held(p)).toEqual([0, 5])
      const pinned = await sql(`SELECT a."pinned",SUM(a."qty") AS "qty" FROM ${t('inventory_lot_allocations')} a JOIN ${t('inventory_reservations')} r ON r."reservationId"=a."reservationId" AND r."status"='ACTIVE' WHERE a."unitId"=:id GROUP BY a."pinned" ORDER BY a."pinned"`, { id: p.pId })

      expect(pinned.map(item => [Boolean(item.pinned), Number(item.qty)])).toEqual([[false, 2], [true, 3]])
      await reconciled(p.pId)
    })

    it('una cuenta que quedó corta no se cobra con lo vencido: pedido, mesa e insumo de un plato', async () => {
      for (const [kind, dish] of [['pedido', false], ['mesa', false], ['pedido', true], ['mesa', true]] as const) {
        const p = await mixed('2020-01-01')
        const sold = dish ? await plateOf(p.pId) : p.pId
        const id = `order_short_y${seq.toString(36).padStart(2, '0')}`
        let link: Record<string, unknown> = { pendingSaleId: id }

        if (kind === 'pedido') await park(id, sold, 3)
        else { const tab = await open(T1, sold, 3)

 link = { tableId: T1, tableSessionId: tab.session.sessionId } }
        expect(await waste(p, 5, p.own)).toMatchObject({ success: true })
        expect(await held(p)).toEqual([0, 0])
        const sales = async () => Number((await sql(`SELECT COUNT("id") AS "n" FROM ${t('stock_history')} WHERE "pId"=:id AND "type"='SALE'`, { id: p.pId }))[0].n)
        const result = await sell(sold, 3, link)

        expect(result).toMatchObject({ success: false, message: expect.stringMatching(/^No se puede vender «Arepa \d+»: se necesitan 3 y solo hay 0 en buen estado\..*Registra una entrada de inventario o quita el producto de la cuenta\.$/) })
        expect(await lots(p.pId)).toEqual([0, 5])
        expect(await stock(p.pId)).toBe(5)
        expect((await row(p.buy)).blockedQty).toBe(5)
        expect(await sales()).toBe(0)
        // Con unidades vigentes, la misma cuenta se cobra.
        await produceMore(p, 3)
        expect(await sell(sold, 3, link)).toMatchObject({ success: true })
        expect(await lots(p.pId)).toEqual([0, 5])
        await clear()
      }
    })

    it('de lo vencido se cobra solo lo que la cuenta ya tenía', async () => {
      const p = await mixed('2099-01-01')
      const tab = await open(T1, p.pId, 12)

      expect(await held(p)).toEqual([10, 2])
      await expireLot(p.buy)
      const link = { tableId: T1, tableSessionId: tab.session.sessionId }

      expect(await waste(p, 14, p.own)).toMatchObject({ success: true })
      expect(await held(p)).toEqual([9, 2])
      expect(await sell(p.pId, 12, link)).toMatchObject({ success: false, message: expect.stringContaining('se necesitan 12 y solo hay 11 en buen estado') })
      await produceMore(p, 1)
      expect(await sell(p.pId, 12, link)).toMatchObject({ success: true })
      expect(await lots(p.pId)).toEqual([0, 3])
      await reconciled(p.pId)
    })
  })

  describe('apagar y encender el control de inventario', () => {
    const switchTo = async (pId: string, on: boolean) => {
      const { SequelizeStockRepository } = require('../infrastructure/repositories/sequelize.controller.repository')

      return await new SequelizeStockRepository(sandbox.db.tenant).updateProductManageStock(pId, on)
    }

    it('devuelve a la mesa y al pedido el origen elegido, y se cobra de ahí', async () => {
      const p = await mixed()
      const tab = await open(T1, p.pId, 1, 'GROUP:SUPPLIER')

      await park('order_lot_1091', p.pId, 4, 'GROUP:SUPPLIER')
      for (let round = 0; round < 2; round++) {
        await switchTo(p.pId, false)
        await switchTo(p.pId, true)
        expect(await held(p, tab.session.sessionId)).toEqual([0, 1])
        expect(await held(p, 'order_lot_1091')).toEqual([0, 4])
        await reconciled(p.pId)
      }
      const pinned = await sql(`SELECT MIN("pinned") AS "pinned" FROM ${t('inventory_lot_allocations')} WHERE "unitId"=:id`, { id: p.pId })

      expect(Boolean(pinned[0].pinned)).toBe(true)
      await waitlist().claim('order_lot_1091', 'cashier-1')
      expect(await sell(p.pId, 4, { pendingSaleId: 'order_lot_1091' }, 'GROUP:SUPPLIER')).toMatchObject({ success: true })
      expect(await sell(p.pId, 1, { tableId: T1, tableSessionId: tab.session.sessionId })).toMatchObject({ success: true })
      expect(await lots(p.pId)).toEqual([10, 0])
      await reconciled(p.pId)
    })

    it('lo que ya no cabe queda automático, sin error', async () => {
      const p = await mixed()
      const tab = await open(T1, p.pId, 4, 'GROUP:SUPPLIER')

      await switchTo(p.pId, false)
      // Con el control apagado, la existencia que se repone es menor: del proveedor vuelven 2.
      await exec(`UPDATE ${t('product_models')} SET "previousStock"=12 WHERE "pId"=:id`, { id: p.pId })
      await switchTo(p.pId, true)
      expect(await held(p, tab.session.sessionId)).toEqual([2, 2])
      await reconciled(p.pId)
    })

    it('lo que venció apagado: la mesa conserva lo suyo y el resto queda apartado', async () => {
      const p = await mixed('2099-01-01')
      const tab = await open(T1, p.pId, 12)

      expect(await held(p, tab.session.sessionId)).toEqual([10, 2])
      await switchTo(p.pId, false)
      await exec(`UPDATE ${t('inventory_lots')} SET "expiresAt"='2020-01-01' WHERE "id"=:id`, { id: p.buy })
      await switchTo(p.pId, true)
      expect(await held(p, tab.session.sessionId)).toEqual([10, 2])
      const [lot] = await sql(`SELECT "blockedQty" FROM ${t('inventory_lots')} WHERE "id"=:id`, { id: p.buy })

      expect(lot.blockedQty).toBe(3)
      expect(await sell(p.pId, 12, { tableId: T1, tableSessionId: tab.session.sessionId })).toMatchObject({ success: true })
      expect(await lots(p.pId)).toEqual([0, 3])
      await reconciled(p.pId)
    })
  })

  it('repetir la reserva de una línea no duplica ni cambia sus lotes', async () => {
    const p = await mixed()
    const { SequelizeCashRepository } = require('@modules/cash_management/infrastructure/repositories/sequelize-cash.repository')
    const { InventoryLedger } = require('../infrastructure/reservations/inventory-ledger')
    const reserve = async () => await new SequelizeCashRepository(STORE).transaction(async (tx: unknown) => await new InventoryLedger(tx, STORE).reserve({
      sessionId: 'rep-session', tableId: T1, actorId: actor.id, lines: [{ itemId: 'rep-item', pId: p.pId, quantity: 2, stockOrigin: 'GROUP:OWN', extras: [] }]
    }))

    await reserve()
    await reserve()
    expect(await held(p)).toEqual([2, 0])
    await reconciled(p.pId)
  })

  it('la migración asigna lo que ya estaba comprometido, sin pasarse del lote', async () => {
    const migration = require('../infrastructure/db/sequelize/migrations/ddl/20261222100000-inventory-lots')
    const p = await mixed()

    await open(T1, p.pId, 6); await open(T2, p.pId, 7)
    await exec(`UPDATE ${t('product_models')} SET "stock"=9 WHERE "pId"=:pId`, { pId: p.pId })
    const qi = sandbox.db.connect().getQueryInterface()

    await migration.down(qi, sandbox.db.tenant); await migration.up(qi, sandbox.db.tenant)
    const rows = await sql(`SELECT a."qty" FROM ${t('inventory_lot_allocations')} a JOIN ${t('inventory_reservations')} r ON r."reservationId"=a."reservationId" WHERE a."unitId"=:pId ORDER BY r."createdAt"`, { pId: p.pId })

    expect(rows.map(row => row.qty)).toEqual([6, 3])
  })
})
