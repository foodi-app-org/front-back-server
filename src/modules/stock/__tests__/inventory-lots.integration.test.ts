/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/** Existencias por origen de punta a punta: 10 propias + 5 del proveedor, ventas, devoluciones, merma y conciliación. */
const STORE = 'store-lots-it'
const actor = { id: 'owner-lots', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(180_000)

const PRICE = 10000
const purchases = () => require('@modules/purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const inventory = () => require('../interfaces/graphql/resolvers/inventory-availability.resolver').inventoryAvailabilityResolvers
const cash = () => require('@modules/cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(actor)
const refunds = () => require('@modules/sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(actor).refunds
const cancellations = () => require('@modules/sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory(actor)
const orders = () => require('@modules/status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers
const context = (access: Record<string, unknown> = { isOwner: true, permissions: {} }) => ({
  restaurant: STORE, access: { idStore: STORE, ...access }, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) }
})

describe('Existencias por origen — integración SQLite', () => {
  const db = () => sandbox.db.connect()
  const t = (name: string) => `\`${sandbox.db.tenant}.${name}\``
  const sql = async (query: string, replacements: Record<string, unknown> = {}) => await db().query(query, { replacements, type: 'SELECT' }) as Array<Record<string, any>>
  let supplierId: string, methodId: string, sessionId: string
  let seq = 0
  const product = async (stock = 0) => String((await sandbox.db.models.Product.schema(sandbox.db.tenant)
    .create({ pName: `P${++seq}`, pCode: `P${seq}`, ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: true, stock })).get('pId'))
  const stockOf = async (id: string) => Number((await sql(`SELECT "stock" FROM ${t('product_models')} WHERE "pId"=:id`, { id }))[0].stock)
  const lots = async (id: string) => (await sql(`SELECT "id","origin","qtyInitial","qtyOnHand","blockedQty","unitCostMinor","thirdPartyId","lotCode","expiresAt","receiptLineId"
    FROM ${t('inventory_lots')} WHERE "unitId"=:id ORDER BY "receivedAtMs","id"`, { id }))
  const quantities = async (id: string) => (await lots(id)).map(lot => [lot.origin, lot.qtyOnHand])
  const reconciled = async (id: string) => { expect((await lots(id)).reduce((sum, lot) => sum + lot.qtyOnHand, 0)).toBe(Math.max(0, await stockOf(id))) }
  const produce = async (unitId: string, units: number, key = `prod-key-${++seq}`, unitCost: string | null = '600') =>
    await inventory().Mutation.registerInventoryEntry(null, { input: { idempotencyKey: key, unitId, origin: 'PRODUCTION', units, unitCost } }, context())
  const receive = async (unitId: string, qty: number, unitCost = '1000', key = `rec-key-${++seq}`) => {
    const result = await purchases().Mutation.receiveGoods(null, { idempotencyKey: key, input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId, qty, unitCost, lotCode: 'L-01', expiresAt: '2027-01-31' }] } }, context())

    if (!result.success) throw new Error(JSON.stringify(result))
    expect(result).toMatchObject({ success: true })

    return result.receipt
  }
  const sellWith = async (ref: string, pId: string, quantity: number, lotId?: string) => {
    const total = (PRICE * quantity).toFixed(2)

    return await orders().Mutation.registerSalesStore(null, {
      input: [{ pId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: quantity, comments: '', dataExtra: [], dataOptional: [], stockOrigin: lotId ? `LOT:${lotId}` : undefined }],
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: methodId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE * quantity,
      paymentInput: { methodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context())
  }
  const sell = async (ref: string, pId: string, quantity: number, lotId?: string) => {
    const result = await sellWith(ref, pId, quantity, lotId)

    if (!result.success) throw new Error(JSON.stringify(result).slice(0, 600))
  }
  const refund = async (ref: string, quantity: number) => {
    const line = (await refunds().preview(ref)).lines[0]

    return await refunds().request({ saleReference: ref, scope: 'SELECTED', cashSessionId: sessionId, items: [{ shoppingCartId: line.shoppingCartId, quantity, disposition: 'RESTOCK' }], reason: 'Cambio', idempotencyKey: `ref-${++seq}` })
  }
  const adjust = async (unitId: string, targetStock: number, lotId?: string) => await inventory().Mutation.adjustInventoryStock(null, { input: { unitType: 'PRODUCT', unitId, targetStock, reason: 'Merma', lotId } }, context())
  /** Pérdida contabilizada (Dr 519530) por cada baja de la unidad, en centavos. */
  const writeOffs = async (id: string) => (await sql(`SELECT l."debitMinor" FROM ${t('journal_entry_lines')} l JOIN ${t('journal_entries')} e ON e."id"=l."entryId"
    JOIN ${t('accounting_accounts')} a ON a."id"=l."accountId" AND a."code"='519530' JOIN ${t('stock_history')} h ON e."sourceId" IN ('writeoff:'||h."id", h."id")
    WHERE h."pId"=:id ORDER BY l."debitMinor"`, { id })).map(row => Number(row.debitMinor))
  /** El caso base: diez de la casa y cinco del proveedor. */
  const mixed = async () => { const id = await product()

 await produce(id, 10); await receive(id, 5)

 return id }

  beforeAll(async () => {
    await sandbox.setup()
    const services = cash()
    const register = await services.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '50000.00', closingTolerance: '0.00', blindCountRequired: false, active: true })

    methodId = (await services.financialMethodReader.findAll(STORE)).find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    sessionId = (await services.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 40 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [methodId] })).id
    supplierId = (await parties().Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Distribuidora Andina', isSupplier: true, isCustomer: false, paymentTermDays: 30 },
      profile: { vatResponsible: true, validFrom: '2026-01-01' }
    }, context())).thirdParty.id
    expect(supplierId).toBeTruthy()
  })
  afterAll(async () => { await sandbox.teardown() })

  // Va primero: el proceso recuerda que las tablas existen, por eso retirar la migración exige reiniciar el servidor.
  it('la migración reparte la existencia previa como LEGACY, es repetible y se puede retirar', async () => {
    const migration = require('../infrastructure/db/sequelize/migrations/ddl/20261222100000-inventory-lots')
    const qi = db().getQueryInterface()
    const id = await product(9)

    await migration.down(qi, sandbox.db.tenant)
    expect(await inventory().Query.inventoryLots(null, { unitId: id }, context())).toMatchObject({ ready: false, onHand: 9, lots: [] })
    await sell('NO-LOTS', id, 1)
    await migration.up(qi, sandbox.db.tenant); await migration.up(qi, sandbox.db.tenant)
    expect(await lots(id)).toMatchObject([{ origin: 'LEGACY', qtyInitial: 8, qtyOnHand: 8, unitCostMinor: null, thirdPartyId: null }])
    const [diff] = await sql(`SELECT COUNT(p."pId") AS "n" FROM ${t('product_models')} p WHERE p."stock">0 AND p."stock"<>COALESCE((SELECT SUM(l."qtyOnHand") FROM ${t('inventory_lots')} l WHERE l."unitId"=p."pId"),0)`)

    expect(Number(diff.n)).toBe(0)
  })

  it('10 propias + 5 del proveedor = 15, cada una con su origen, costo, lote y proveedor', async () => {
    const id = await mixed()

    expect(await stockOf(id)).toBe(15)
    expect(await lots(id)).toMatchObject([
      { origin: 'PRODUCTION', qtyInitial: 10, qtyOnHand: 10, unitCostMinor: 60000, thirdPartyId: null },
      { origin: 'PURCHASE', qtyInitial: 5, qtyOnHand: 5, unitCostMinor: 100000, thirdPartyId: supplierId, lotCode: 'L-01', expiresAt: '2027-01-31' }
    ])
  })

  it('la venta consume por orden de entrada y la devolución vuelve al lote del que salió', async () => {
    const id = await mixed()

    await sell('FIFO', id, 12)
    expect(await quantities(id)).toEqual([['PRODUCTION', 0], ['PURCHASE', 3]])
    await refund('FIFO', 3)
    expect(await quantities(id)).toEqual([['PRODUCTION', 1], ['PURCHASE', 5]])
    await reconciled(id)
  })

  it('selección manual: sale del lote elegido; si no alcanza, la venta se rechaza completa', async () => {
    const id = await mixed()
    const bought = (await lots(id))[1].id

    await sell('MANUAL', id, 2, bought)
    expect(await quantities(id)).toEqual([['PRODUCTION', 10], ['PURCHASE', 3]])
    expect(await sellWith('MANUAL-NO', id, 4, bought)).toMatchObject({ success: false, message: 'El lote elegido solo tiene 3 unidades' })
    expect(await stockOf(id)).toBe(13)
    expect(await quantities(id)).toEqual([['PRODUCTION', 10], ['PURCHASE', 3]])
  })

  it('cancelar la venta devuelve todo a sus lotes', async () => {
    const id = await mixed()

    await sell('CANCEL', id, 12)
    await cancellations().request({ saleReference: 'CANCEL', disposition: 'RESTOCK', cashSessionId: sessionId, reason: 'Error', idempotencyKey: `can-${++seq}` })
    expect(await quantities(id)).toEqual([['PRODUCTION', 10], ['PURCHASE', 5]])
  })

  it('reintentar una entrada, una recepción o una venta no duplica lotes', async () => {
    const id = await product()

    await produce(id, 4, 'same-prod-key'); await produce(id, 4, 'same-prod-key')
    await receive(id, 3, '1000', 'same-rec-key'); await receive(id, 3, '1000', 'same-rec-key')
    await sell('REPLAY', id, 1); await sell('REPLAY', id, 1)
    expect(await quantities(id)).toEqual([['PRODUCTION', 3], ['PURCHASE', 3]])
    await reconciled(id)
  })

  it('merma: indica de qué lote sale, o sigue el orden de entrada', async () => {
    const id = await mixed()
    const bought = (await lots(id))[1].id

    expect(await adjust(id, 13, bought)).toMatchObject({ success: true })
    expect(await quantities(id)).toEqual([['PRODUCTION', 10], ['PURCHASE', 3]])
    expect(await adjust(id, 12)).toMatchObject({ success: true })
    expect(await quantities(id)).toEqual([['PRODUCTION', 9], ['PURCHASE', 3]])
    expect(await adjust(id, 8, bought)).toMatchObject({ success: false })
    expect(await stockOf(id)).toBe(12)
  })

  it('devolver al proveedor y anular la recepción salen de su propio lote', async () => {
    const id = await product()

    await produce(id, 10)
    const receipt = await receive(id, 5)

    expect(await purchases().Mutation.returnGoodsToSupplier(null, { idempotencyKey: 'ret-key-0001', receiptLineId: receipt.lines[0].id, qty: 2, reason: 'Golpeadas' }, context())).toMatchObject({ success: true })
    expect(await quantities(id)).toEqual([['PRODUCTION', 10], ['PURCHASE', 3]])
    const other = await receive(id, 4)

    expect(await purchases().Mutation.reverseGoodsReceipt(null, { id: other.id, reason: 'Duplicada' }, context())).toMatchObject({ success: true })
    expect(await quantities(id)).toEqual([['PRODUCTION', 10], ['PURCHASE', 3], ['PURCHASE', 0]])
    await reconciled(id)
  })

  it('una existencia anterior queda «sin origen registrado»; el costo declarado después no le inventa proveedor', async () => {
    const id = await product(7)

    await adjust(id, 6)
    expect(await lots(id)).toMatchObject([{ origin: 'LEGACY', qtyOnHand: 6, unitCostMinor: null, thirdPartyId: null }])
    await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: `open-${id}`, lines: [{ unitType: 'PRODUCT', unitId: id, unitCost: '500' }] }, context())
    await receive(id, 5)
    expect(await lots(id)).toMatchObject([{ origin: 'LEGACY', qtyOnHand: 6, unitCostMinor: 50000, thirdPartyId: null }, { origin: 'PURCHASE', qtyOnHand: 5, unitCostMinor: 100000 }])
  })

  describe('consultas', () => {
    const read = async (id: string, ctx = context()) => await inventory().Query.inventoryLots(null, { unitId: id }, ctx)

    it('el desglose suma el total y separa lo apartado', async () => {
      const id = await mixed()
      const bought = (await lots(id))[1].id
      const hold = async (blockedQty: number, reason = 'Golpeadas') => await inventory().Mutation.holdInventoryLot(null, { input: { lotId: bought, blockedQty, reason } }, context())

      expect(await hold(9)).toMatchObject({ success: false, code: 'INVENTORY_LOT_QTY_INVALID' })
      expect(await hold(2, ' ')).toMatchObject({ success: false, code: 'INVENTORY_LOT_REASON_REQUIRED' })
      expect(await hold(2)).toMatchObject({ success: true }); expect(await hold(2)).toMatchObject({ success: true })
      const view = await read(id)

      expect(view).toMatchObject({ ready: true, onHand: 15, own: 10, supplier: 5, other: 0, blocked: 2, reserved: 0 })
      expect(view.lots[1]).toMatchObject({ supplierName: 'Distribuidora Andina', documentLabel: expect.stringMatching(/^Recepción \d+$/), unitCost: '1000.00', costStatus: 'PENDING', blockReason: 'Golpeadas', availableQty: 3 })
      // Lo apartado no se vende: de 15 solo hay 13.
      expect(await sellWith('HELD-NO', id, 14)).toMatchObject({ success: false })
      await sell('HELD', id, 13)
      expect(await quantities(id)).toEqual([['PRODUCTION', 0], ['PURCHASE', 2]])
      // La merma de lo dañado sale de su lote y libera el bloqueo.
      expect(await adjust(id, 0, bought)).toMatchObject({ success: true })
      expect(await read(id)).toMatchObject({ onHand: 0, blocked: 0, reserved: 0 })
    })

    it('un lote elegido no puede vender lo que tiene apartado, aunque el producto tenga otras unidades', async () => {
      const id = await mixed()
      const bought = (await lots(id))[1].id

      await inventory().Mutation.holdInventoryLot(null, { input: { lotId: bought, blockedQty: 4, reason: 'Revisión' } }, context())
      expect(await sellWith('HELD-LOT-NO', id, 2, bought)).toMatchObject({ success: false, message: 'El lote elegido solo tiene 1 unidad' })
      await sell('HELD-LOT', id, 1, bought)
      expect(await read(id)).toMatchObject({ own: 10, supplier: 4, blocked: 4 })
    })

    it('la primera venta de un producto que aún no tenía lotes queda trazada', async () => {
      const id = await product(7)

      await sell('FIRST', id, 2)
      expect(await quantities(id)).toEqual([['LEGACY', 5]])
      expect(await inventory().Query.saleInventoryLots(null, { saleReference: 'FIRST' }, context())).toMatchObject([{ unitId: id, lots: [{ origin: 'LEGACY', qty: 2 }] }])
    })

    it('liberar lo apartado lo devuelve a la venta', async () => {
      const id = await mixed()
      const own = (await lots(id))[0].id
      const hold = async (blockedQty: number) => await inventory().Mutation.holdInventoryLot(null, { input: { lotId: own, blockedQty, reason: 'Revisión' } }, context())

      await hold(10); expect(await sellWith('REL-NO', id, 6)).toMatchObject({ success: false })
      await hold(0); await sell('REL', id, 6)
    })

    it('kardex: saldos antes y después, documento, proveedor, usuario y lotes; por páginas', async () => {
      const id = await mixed()

      await sell('KDX', id, 12); await refund('KDX', 1); await adjust(id, 3)
      const page = async (after: string | null) => await inventory().Query.inventoryMovements(null, { unitId: id, first: 2, after }, context())
      const items: any[] = []
      let after: string | null = null

      do { const next: any = await page(after)

 items.push(...next.items); after = next.nextCursor } while (after)
      expect(items.map(item => [item.label, item.delta, item.before, item.after])).toEqual([
        ['Ajuste', -1, 4, 3], ['Devolución', 1, 3, 4], ['Venta', -12, 15, 3], ['Compra recibida', 5, 10, 15], ['Preparación propia', 10, 0, 10]
      ])
      expect(items[2]).toMatchObject({ documentLabel: 'Venta KDX', saleReference: 'KDX', userName: actor.id, lots: [{ origin: 'PRODUCTION', qty: -10 }, { origin: 'PURCHASE', qty: -2, supplierName: 'Distribuidora Andina' }] })
      expect(items[3]).toMatchObject({ supplierName: 'Distribuidora Andina', unitCost: '1000.00', userName: actor.id })
      expect(await inventory().Query.saleInventoryLots(null, { saleReference: 'KDX' }, context())).toMatchObject([{ unitId: id, lots: [{ origin: 'PRODUCTION', qty: 10 }, { origin: 'PURCHASE', qty: 1 }] }])
      await expect(inventory().Query.inventoryMovements(null, { unitId: id, after: 'x' }, context())).rejects.toThrow('La página solicitada no es válida')
    })

    it('el orden es cronológico aunque el movimiento venga de vías distintas', async () => {
      const id = await mixed()

      await adjust(id, 14); await sell('ORD', id, 1); await adjust(id, 12); await refund('ORD', 1); await produce(id, 1)
      const { items } = await inventory().Query.inventoryMovements(null, { unitId: id, first: 20 }, context())

      expect(items.map((item: any) => item.delta)).toEqual([1, 1, -1, -1, -1, 5, 10])
      const paged: any[] = []
      let after: string | null = null

      do { const next: any = await inventory().Query.inventoryMovements(null, { unitId: id, first: 3, after }, context())

 paged.push(...next.items); after = next.nextCursor } while (after)
      expect(paged).toEqual(items)
      expect((await inventory().Query.productStockMovements(null, { pId: id, limit: 10 }, context())).map((item: any) => item.delta)).toEqual([1, 1, -1, -1, -1, 5, 10])
    })

    it('sin permiso no se ven costos ni proveedores', async () => {
      const id = await mixed()
      const seller = context({ isOwner: false, permissions: { products: ['read'] } })

      expect((await read(id, seller)).lots[1]).toMatchObject({ origin: 'PURCHASE', unitCost: null, costStatus: null, supplierId: null, supplierName: null })
      const { items } = await inventory().Query.inventoryMovements(null, { unitId: id }, seller)

      expect(items[0]).toMatchObject({ unitCost: null, supplierName: null })
    })

    it('la factura corrige el costo del lote al leerlo, sin tocar lo ya vendido', async () => {
      const id = await product()
      const receipt = await receive(id, 5)
      const invoice = await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: 'inv-lots-0001', input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: 'L1', issueDate: '2026-12-01', lines: [{ receiptLineId: receipt.lines[0].id, qty: 5, unitPrice: '1200' }] } }, context())

      expect(invoice).toMatchObject({ success: true })
      expect((await read(id)).lots[0]).toMatchObject({ unitCost: '1200.00', costStatus: 'FINAL' })
    })

    it('reporte por origen y proveedor: unidades y costo; sin costo no inventa cifra', async () => {
      const bare = await product()

      await produce(bare, 3, undefined, null); await sell('NOCOST', bare, 1)
      const { ready, rows } = await inventory().Query.inventoryOriginReport(null, { from: '2020-01-01T00:00:00Z', to: '2100-01-01T00:00:00Z' }, context())

      expect(ready).toBe(true)
      expect(rows.find((row: any) => row.origin === 'PRODUCTION')).toMatchObject({ soldCost: null, soldWithoutCost: 1 })
      expect(rows.find((row: any) => row.origin === 'PURCHASE')).toMatchObject({ supplierName: 'Distribuidora Andina', soldCost: expect.any(String), soldWithoutCost: 0 })
      const [total] = await sql(`SELECT SUM("stock") AS "units" FROM ${t('product_models')} WHERE "pId" IN (SELECT "unitId" FROM ${t('inventory_lots')})`)

      expect(rows.reduce((sum: number, row: any) => sum + row.onHand, 0)).toBe(Number(total.units))
    })
  })

  it('si la operación falla a mitad, ni existencias ni lotes cambian', async () => {
    const id = await mixed()
    const before = await lots(id)
    const { InventoryLots } = require('../infrastructure/lots/inventory-lots')
    const spy = jest.spyOn(InventoryLots.prototype, 'take').mockRejectedValueOnce(new Error('corte'))

    await sellWith('CUT', id, 2).catch(() => null)
    spy.mockRestore()
    expect(await stockOf(id)).toBe(15)
    expect(await lots(id)).toEqual(before)
  })

  it('ventas simultáneas de las últimas unidades: ni existencia negativa ni lotes descuadrados', async () => {
    const id = await product()

    await produce(id, 2); await receive(id, 1)
    const results = await Promise.all(Array.from({ length: 6 }, async (_, i) => await sellWith(`RACE-${i}`, id, 1)))

    expect(results.filter(result => result.success)).toHaveLength(3)
    expect(await stockOf(id)).toBe(0)
    await reconciled(id)
  })

  describe('rentabilidad por origen', () => {
    const dashboard = () => require('@modules/dashboard_commercial/interfaces/graphql/resolvers/dashboard-commercial.resolver').dashboardCommercialResolvers ?? require('@modules/dashboard_commercial/interfaces/graphql/resolvers/dashboard-commercial.resolver')
    const resolver = () => { const found = dashboard()

 return (found.Query ? found : Object.values(found).find((item: any) => item?.Query) as any).Query }
    const finance = () => context({ isOwner: false, permissions: { finance: ['read'] } })
    const byOrigin = async (productId: string) => await resolver().getProductOriginProfitability(null, { productId }, finance())

    it('separa lo propio de lo comprado sin cambiar el costo contable', async () => {
      const id = await product()

      await produce(id, 10, undefined, '3000'); await receive(id, 5, '5000')
      await sell('PROFIT-1', id, 12)
      const view = await byOrigin(id)

      expect(view.rows).toMatchObject([
        { origin: 'PRODUCTION', units: 10, revenueExTax: 100000, cost: 30000, profit: 70000, marginPct: 70, provisional: false },
        { origin: 'PURCHASE', supplierName: 'Distribuidora Andina', units: 2, revenueExTax: 20000, cost: 10000, profit: 10000, marginPct: 50, provisional: true }
      ])
      // Contable: 12 unidades al promedio de (10×3.000 + 5×5.000) ÷ 15. Analítico: 10×3.000 + 2×5.000.
      expect(view).toMatchObject({ ready: true, untracedSales: 0, revenueExTax: 120000, accountingCost: 44000, accountingProfit: 76000, analyticCost: 40000, analyticProfit: 80000 })
      const official = await resolver().getProductProfitability(null, { productId: id }, finance())

      expect(official.history).toMatchObject({ units: 12, revenueExTax: 120000, cost: 44000, profit: 76000 })
      await refund('PROFIT-1', 1)
      const after = await byOrigin(id)

      expect(after.rows.map((row: any) => [row.origin, row.units, row.revenueExTax, row.cost])).toEqual([['PRODUCTION', 10, 100000, 30000], ['PURCHASE', 1, 10000, 5000]])
      expect(after.revenueExTax).toBe(110000)
    })

    it('sin costo de un origen no inventa su utilidad ni la del total', async () => {
      const id = await product(4)

      await sell('PROFIT-2', id, 2)
      const view = await byOrigin(id)

      expect(view.rows).toMatchObject([{ origin: 'LEGACY', units: 2, unknownCostUnits: 2, revenueExTax: 20000, cost: null, profit: null, marginPct: null }])
      expect(view).toMatchObject({ analyticCost: null, analyticProfit: null, accountingCost: null })
    })

    it('si la misma venta también lo gastó en una receta, no adivina el lote de lo vendido directo', async () => {
      const { SequelizeRecipeRepository } = require('@modules/recipes/infrastructure/recipe.repository')
      const id = await mixed()
      const plate = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: `Plato ${++seq}`, pCode: `PL${seq}`, ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: false, stock: 0 })).get('pId'))

      await new SequelizeRecipeRepository(STORE).save(plate, [{ ingredientId: id, qty: 4 }], actor.id)
      const total = (PRICE * 3).toFixed(2)

      expect(await orders().Mutation.registerSalesStore(null, {
        input: [{ pId: plate, cantProducts: 1 }, { pId: id, cantProducts: 2 }].map((line, index) => ({ ...line, shoppingCartRefCode: 'CART-MIX', refCodePid: `REF-MIX-${index}`, comments: '', dataExtra: [], dataOptional: [] })),
        pCodeRef: 'MIX', shoppingCartRefCode: 'CART-MIX', payId: methodId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE * 3,
        paymentInput: { methodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: 'pay-MIX', confirmed: true }
      }, context())).toMatchObject({ success: true })
      expect(await byOrigin(id)).toMatchObject({ rows: [], untracedSales: 1, untracedRevenue: 20000, revenueExTax: 20000, analyticCost: null, analyticProfit: null })
      // Otra venta solo directa sí se atribuye, con sus dos unidades.
      await sell('MIX-2', id, 2)
      expect(await byOrigin(id)).toMatchObject({ rows: [{ origin: 'PRODUCTION', units: 2, revenueExTax: 20000 }], untracedSales: 1, untracedRevenue: 20000, revenueExTax: 40000 })
    })

    it('una cortesía sin rastro deja el costo analítico sin dato: 2.000 contables no pueden pasar por 1.000', async () => {
      const { SequelizeRecipeRepository } = require('@modules/recipes/infrastructure/recipe.repository')
      const id = await product()

 await produce(id, 10, undefined, '1000')
      const plate = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: `Plato ${++seq}`, pCode: `PL${seq}`, ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: false, stock: 0 })).get('pId'))

      await new SequelizeRecipeRepository(STORE).save(plate, [{ ingredientId: id, qty: 1 }], actor.id)
      const price = async (value: number) => { await db().query(`UPDATE ${t('product_models')} SET "ProPrice"=:value WHERE "pId"=:id`, { replacements: { id, value } }) }
      const total = PRICE.toFixed(2)

      await price(0)
      expect(await orders().Mutation.registerSalesStore(null, {
        input: [plate, id].map((pId, index) => ({ pId, cantProducts: 1, shoppingCartRefCode: 'CART-GIFT', refCodePid: `REF-GIFT-${index}`, comments: '', dataExtra: [], dataOptional: [] })),
        pCodeRef: 'GIFT', shoppingCartRefCode: 'CART-GIFT', payId: methodId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE,
        paymentInput: { methodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: 'pay-GIFT', confirmed: true }
      }, context())).toMatchObject({ success: true })
      await price(PRICE)
      await sell('PAID', id, 1)
      expect(await byOrigin(id)).toMatchObject({ rows: [{ origin: 'PRODUCTION', units: 1, revenueExTax: 10000, cost: 1000 }], accountingCost: 2000, analyticCost: null, analyticProfit: null, untracedSales: 1, untracedRevenue: 0 })
    })

    it('una venta devuelta por completo no cuenta como sin rastro, con costo conocido o no', async () => {
      const known = await product()

 await produce(known, 2, undefined, '1000')
      const unknown = await product(2)

      for (const [ref, id] of [['BACK-1', known], ['BACK-2', unknown]] as const) {
        await sell(ref, id, 1)
        await refund(ref, 1)
        expect(await byOrigin(id)).toMatchObject({ rows: [], untracedSales: 0, untracedRevenue: 0, revenueExTax: 0 })
      }
    })

    it('exige permiso de finanzas', async () => {
      await expect(resolver().getProductOriginProfitability(null, { productId: 'x' }, context({ isOwner: false, permissions: { products: ['read'] } }))).rejects.toThrow()
    })
  })

  describe('ajuste con la existencia que vio quien ajusta', () => {
    const reduce = async (unitId: string, seen: number, units: number, expectedStock: number | null = seen) => await inventory().Mutation.adjustInventoryStock(null, { input: { unitType: 'PRODUCT', unitId, targetStock: seen - units, reason: 'Merma', expectedStock } }, context())

    it.each([['llegó una recepción', 10], ['se vendieron', -3]])('%s entre la lectura y el envío: rechaza con la existencia actual y no saca nada', async (_, change) => {
      const id = await product()

 await produce(id, 10, undefined, '1000')
      if (change > 0) await receive(id, change, '1000')
      else await sell(`SEEN-${id}`, id, -change)
      const now = 10 + change

      expect(await reduce(id, 10, 5)).toMatchObject({ success: false, code: 'INVENTORY_STOCK_CHANGED', stock: now, details: { onHand: now, expected: 10 }, message: expect.stringContaining(`ahora hay ${now}`) })
      expect(await stockOf(id)).toBe(now)
      expect(await writeOffs(id)).toEqual([])
      expect(await reduce(id, now, 5)).toMatchObject({ success: true, previous: now, stock: now - 5 })
      expect(await writeOffs(id)).toEqual([500000])
      await reconciled(id)
    })

    it('el doble envío saca las unidades una sola vez; sin el campo, igual que antes', async () => {
      const id = await product()

 await produce(id, 10, undefined, '1000')
      expect(await reduce(id, 10, 1)).toMatchObject({ success: true, stock: 9 })
      expect(await reduce(id, 10, 1)).toMatchObject({ success: false, code: 'INVENTORY_STOCK_CHANGED', stock: 9 })
      expect(await writeOffs(id)).toEqual([100000])
      expect(await reduce(id, 10, 2, null)).toMatchObject({ success: true, previous: 9, stock: 8 })
    })
  })

  describe('lo apartado no es de ninguna cuenta', () => {
    const limited = () => context({ isOwner: false, permissions: { inventory: ['update'], products: ['update'] } })
    const set = async (id: string, stock: number) => (await inventory().Mutation.adjustInventoryStock(null, { input: { unitType: 'PRODUCT', unitId: id, targetStock: stock, reason: 'Merma' } }, limited()))
    const hold = async (id: string, qty: number, index = 0) => { expect(await inventory().Mutation.holdInventoryLot(null, { input: { lotId: (await lots(id))[index].id, blockedQty: qty, reason: 'Vencidas' } }, context())).toMatchObject({ success: true }) }
    const holds = async (id: string) => await sql(`SELECT "quantity" FROM ${t('inventory_reservations')} WHERE "unitId"=:id AND "sourceType"='LOT_HOLD' AND "status"='ACTIVE'`, { id })
    const onTable = async (id: string, quantity: number) => await db().query(`INSERT INTO ${t('inventory_reservations')}
      ("reservationId","idStore","unitType","unitId","sourceType","sourceId","sessionId","tableId","quantity","consumedQty","releasedQty","status","createdBy","createdAt","updatedAt","version")
      VALUES (:key,:store,'PRODUCT',:id,'TABLE_SESSION_ITEM',:key,'tab','table',:quantity,0,0,'ACTIVE','waiter',:at,:at,1)`, { replacements: { key: `hold-${++seq}`, store: STORE, id, quantity, at: new Date().toISOString() } })

    it('ajustar por debajo de lo apartado no pide autorización; por debajo de una cuenta, sí, y dice cuál es cuál', async () => {
      const id = await product()

 await produce(id, 10)
      await hold(id, 3)
      expect(await set(id, 2)).toMatchObject({ success: true, stock: 2, shortage: 0 })
      expect(await holds(id)).toEqual([{ quantity: 2 }])
      const other = await product()

 await produce(other, 10)
      await hold(other, 3); await onTable(other, 2)
      expect(await set(other, 4)).toMatchObject({ success: false, code: 'INVENTORY_BELOW_COMMITTED', message: expect.stringContaining('hay 2 comprometidas en mesas o pedidos en espera y 3 apartadas por daño o vencimiento'), details: { reserved: 5, blocked: 3 } })
      expect(await stockOf(other)).toBe(10)
    })

    it('la venta explica por qué no alcanza', async () => {
      const id = await product()

 await produce(id, 10); await hold(id, 3)
      expect(await sellWith('ASIDE', id, 8)).toMatchObject({ success: false, message: expect.stringContaining('Hay 3 apartadas por daño o vencimiento.') })
    })

    it('desactivar y dar de baja: 10 u., 3 apartadas y 2 en una mesa → salen 8 con un solo asiento y quedan 2', async () => {
      const id = await product()

 await produce(id, 6, undefined, '1000'); await receive(id, 4, '1000')
      await hold(id, 3, 1); await onTable(id, 2)
      expect(await inventory().Query.productDisableImpact(null, { pId: id }, context())).toMatchObject({ totalReserved: 5, totalBlocked: 3, units: [{ stock: 10, reserved: 5, blocked: 3 }] })
      const input = { pId: id, inventory: 'WRITE_OFF', reason: 'Descontinuado' }

      expect(await inventory().Mutation.disableProductWithInventory(null, { input }, limited())).toMatchObject({ success: false, code: 'PRODUCT_HAS_COMMITMENTS', message: expect.stringContaining('Hay 2 unidades comprometidas') })
      expect(await inventory().Mutation.disableProductWithInventory(null, { input }, context({ isOwner: true, permissions: { inventory: ['update'] } }))).toMatchObject({ success: true, writtenOffUnits: 8, message: expect.stringContaining('Quedan 2 unidades comprometidas') })
      expect(await stockOf(id)).toBe(2)
      expect(await holds(id)).toEqual([])
      expect((await lots(id)).reduce((sum, lot) => sum + lot.blockedQty, 0)).toBe(0)
      expect(await writeOffs(id)).toEqual([800000])
      await reconciled(id)
    })

    it('solo apartadas: se desactiva y se da de baja todo sin autorización; KEEP las conserva', async () => {
      const id = await product()

 await produce(id, 5); await hold(id, 5)
      expect(await inventory().Mutation.disableProductWithInventory(null, { input: { pId: id, inventory: 'KEEP' } }, limited())).toMatchObject({ success: true, keptUnits: 5 })
      expect(await holds(id)).toEqual([{ quantity: 5 }])
      expect(await inventory().Mutation.disableProductWithInventory(null, { input: { pId: id, inventory: 'WRITE_OFF', reason: 'Vencidas' } }, limited())).toMatchObject({ success: true, writtenOffUnits: 5 })
      expect(await stockOf(id)).toBe(0)
      expect(await holds(id)).toEqual([])
      await reconciled(id)
    })
  })

  describe('interruptor de control de inventario', () => {
    const switchTo = async (id: string, on: boolean) => {
      const { SequelizeStockRepository } = require('../infrastructure/repositories/sequelize.controller.repository')

      return await new SequelizeStockRepository(sandbox.db.tenant).updateProductManageStock(id, on)
    }
    const view = async (id: string) => (await sql(`SELECT "origin","qtyOnHand","blockedQty","blockReason","unitCostMinor","thirdPartyId","expiresAt" FROM ${t('inventory_lots')} WHERE "unitId"=:id ORDER BY "receivedAtMs","id"`, { id }))
    const held = async (id: string) => await sql(`SELECT "quantity"-"consumedQty"-"releasedQty" AS "qty" FROM ${t('inventory_reservations')} WHERE "unitId"=:id AND "sourceType"='LOT_HOLD' AND "status"='ACTIVE' ORDER BY 1`, { id })

    it('apagar y encender devuelve cada unidad a su lote, con lo apartado, su motivo y su costo', async () => {
      const id = await mixed()
      const [own, bought] = await lots(id)

      await inventory().Mutation.holdInventoryLot(null, { input: { lotId: bought.id, blockedQty: 5, reason: 'Vencidas' } }, context())
      await inventory().Mutation.holdInventoryLot(null, { input: { lotId: own.id, blockedQty: 3, reason: 'Golpeadas' } }, context())
      const [before, holds] = [await view(id), await held(id)]

      for (let round = 0; round < 2; round++) {
        await switchTo(id, false)
        expect(await stockOf(id)).toBe(0)
        await reconciled(id)
        expect(await held(id)).toEqual([])
        await switchTo(id, true)
        expect(await view(id)).toEqual(before)
        expect(await held(id)).toEqual(holds)
      }
      expect(await stockOf(id)).toBe(15)
      expect(await sellWith('SW-NO', id, 8)).toMatchObject({ success: false })
      await sell('SW-SI', id, 7)
      expect(await quantities(id)).toEqual([['PRODUCTION', 3], ['PURCHASE', 5]])
      await reconciled(id)
    })

    it('lo que venció con el control apagado vuelve apartado', async () => {
      const id = await product()

      await receive(id, 5)
      await switchTo(id, false)
      await db().query(`UPDATE ${t('inventory_lots')} SET "expiresAt"='2020-01-01' WHERE "unitId"=:id`, { replacements: { id } })
      await switchTo(id, true)
      expect(await view(id)).toMatchObject([{ origin: 'PURCHASE', qtyOnHand: 5, blockedQty: 5, blockReason: 'Venció el 2020-01-01' }])
      expect(await sellWith('SW-EXP', id, 1)).toMatchObject({ success: false })
    })

    it('lo que el apagado no sacó de un lote entra sin origen', async () => {
      const id = await product()

      await produce(id, 2)
      await switchTo(id, false)
      await db().query(`UPDATE ${t('product_models')} SET "previousStock"=5 WHERE "pId"=:id`, { replacements: { id } })
      await switchTo(id, true)
      expect((await quantities(id)).sort()).toEqual([['LEGACY', 3], ['PRODUCTION', 2]])
      await reconciled(id)
    })

    it('apagar y encender no cuenta como salida en el informe por origen', async () => {
      const id = await mixed()
      const report = async () => (await inventory().Query.inventoryOriginReport(null, { from: '2020-01-01T00:00:00Z', to: '2100-01-01T00:00:00Z' }, context())).rows.map((row: any) => [row.origin, row.supplierName, row.entered, row.sold, row.otherOut, row.onHand])
      const before = await report()

      await switchTo(id, false)
      await switchTo(id, true)
      expect(await report()).toEqual(before)
    })

    it('encender con existencia guardada crea su lote, en producto y en complemento', async () => {
      const id = await product(6)

      await db().query(`UPDATE ${t('product_models')} SET "manageStock"=0 WHERE "pId"=:id`, { replacements: { id } })
      await switchTo(id, true)
      expect(await quantities(id)).toEqual([['LEGACY', 6]])
      const exPid = String((await sandbox.db.models.ProductExtra.schema(sandbox.db.tenant).create({ pId: id, extraName: 'Queso', extraPrice: 1000, exState: 1, state: 1, manageStock: true, stock: 4, idStore: STORE })).get('exPid'))
      const { SequelizeCashRepository } = require('@modules/cash_management/infrastructure/repositories/sequelize-cash.repository')
      const { InventoryLedger } = require('../infrastructure/reservations/inventory-ledger')

      await new SequelizeCashRepository(STORE).transaction(async (tx: unknown) => await new InventoryLedger(tx, STORE).syncManagement({ unitType: 'EXTRA', unitId: exPid }, true))
      expect(await quantities(exPid)).toEqual([['LEGACY', 4]])
    })
  })

  it('entrada con existencia negativa previa: de −3, entran 5 y los lotes suman 2', async () => {
    // La existencia previa (−3) se deduce de la final (2) y de lo que entró (5).
    const id = await product()
    const { InventoryLots } = require('../infrastructure/lots/inventory-lots')

    await db().transaction(async (tx: any) => {
      await db().query(`UPDATE ${t('product_models')} SET "stock"=2 WHERE "pId"=:id`, { replacements: { id }, transaction: tx })
      await new InventoryLots(STORE, tx).apply({ unit: { unitType: 'PRODUCT', unitId: id }, delta: 5, movementId: 'neg-entry', source: null })
    })
    expect((await lots(id)).reduce((sum, lot) => sum + lot.qtyOnHand, 0)).toBe(2)
  })

  it('apartar y liberar piden motivo; al liberar una parte, lo que queda conserva el suyo', async () => {
    const id = await mixed()
    const lotId = (await lots(id))[1].id
    const hold = async (blockedQty: number, reason?: string) => await inventory().Mutation.holdInventoryLot(null, { input: { lotId, blockedQty, reason } }, context())
    const state = async () => (await sql(`SELECT "blockedQty","blockReason" FROM ${t('inventory_lots')} WHERE "id"=:lotId`, { lotId }))[0]
    const notes = async () => (await sql(`SELECT "blockedDelta","note" FROM ${t('inventory_lot_moves')} WHERE "lotId"=:lotId AND "kind"='HOLD' ORDER BY "atMs","id"`, { lotId })).map(row => [row.blockedDelta, row.note])

    expect(await hold(4)).toMatchObject({ success: false, code: 'INVENTORY_LOT_REASON_REQUIRED' })
    expect(await hold(4, 'Golpeadas')).toMatchObject({ success: true })
    expect(await hold(2)).toMatchObject({ success: false, code: 'INVENTORY_LOT_REASON_REQUIRED' })
    expect(await hold(0)).toMatchObject({ success: false, code: 'INVENTORY_LOT_REASON_REQUIRED' })
    expect(await hold(4)).toMatchObject({ success: true })
    expect(await state()).toEqual({ blockedQty: 4, blockReason: 'Golpeadas' })
    expect(await hold(2, 'Se revisaron y están bien')).toMatchObject({ success: true })
    expect(await state()).toEqual({ blockedQty: 2, blockReason: 'Golpeadas' })
    expect(await hold(3, 'Otra golpeada')).toMatchObject({ success: true })
    expect(await state()).toEqual({ blockedQty: 3, blockReason: 'Otra golpeada' })
    await db().query(`UPDATE ${t('inventory_lots')} SET "blockReason"=NULL WHERE "id"=:lotId`, { replacements: { lotId } })
    expect(await hold(1, 'Revisadas')).toMatchObject({ success: true })
    expect(await state()).toEqual({ blockedQty: 1, blockReason: 'Revisadas' })
    expect(await hold(0, 'Todo bien')).toMatchObject({ success: true })
    expect(await state()).toEqual({ blockedQty: 0, blockReason: null })
    expect(await notes()).toEqual([[4, 'Golpeadas'], [-2, 'Se revisaron y están bien'], [1, 'Otra golpeada'], [-2, 'Revisadas'], [-1, 'Todo bien']])
  })

  describe('costo del lote comprado', () => {
    const lotCost = async (id: string) => { const { unitCost, costStatus } = (await inventory().Query.inventoryLots(null, { unitId: id }, context())).lots[0]

 return [unitCost, costStatus] }
    const giveBack = async (receiptLineId: string, qty: number) => { expect(await purchases().Mutation.returnGoodsToSupplier(null, { idempotencyKey: `back-key-${++seq}`, receiptLineId, qty, reason: 'Dañadas' }, context())).toMatchObject({ success: true }) }
    const bill = async (receiptLineId: string, qty: number, unitPrice: string) => {
      const result = await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: `bill-key-${++seq}`, input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: `LC${seq}`, issueDate: '2026-12-01', lines: [{ receiptLineId, qty, unitPrice }] } }, context())

      expect(result).toMatchObject({ success: true })

      return result.invoice
    }
    const credit = async (invoice: any, qty: number, base?: string) => {
      expect(await purchases().Mutation.registerSupplierCreditNote(null, { idempotencyKey: `note-key-${++seq}`, input: { invoiceId: invoice.id, docNumber: `NL${seq}`, issueDate: '2026-12-05', reason: 'Ajuste', lines: [{ invoiceLineId: invoice.lines[0].id, qty, base }] } }, context())).toMatchObject({ success: true })
    }

    it('lo devuelto sin facturar no cuenta: 10 a 100, vuelven 4, se facturan 6 a 120 → 120', async () => {
      const id = await product()
      const line = (await receive(id, 10, '100')).lines[0].id

      await giveBack(line, 4)
      expect(await lotCost(id)).toEqual(['100.00', 'PENDING'])
      const invoice = await bill(line, 3, '120')

      expect(await lotCost(id)).toEqual(['110.00', 'PENDING'])
      await bill(line, 3, '120')
      expect(await lotCost(id)).toEqual(['120.00', 'FINAL'])
      // Una devolución de lo ya facturado no cambia lo que costó cada unidad.
      await credit(invoice, 1)
      expect(await lotCost(id)).toEqual(['120.00', 'FINAL'])
    })

    it('todo devuelto sin facturar: queda el provisional', async () => {
      const id = await product()
      const line = (await receive(id, 2, '100')).lines[0].id

      await giveBack(line, 2)
      expect((await inventory().Query.inventoryLots(null, { unitId: id, includeEmpty: true }, context())).lots[0]).toMatchObject({ unitCost: '100.00', costStatus: 'PENDING' })
    })

    it('la rebaja del proveedor baja el costo completo, aunque parte ya se haya vendido: 10 × 100 − 200 → 80', async () => {
      const id = await product()
      const line = (await receive(id, 10, '100')).lines[0].id
      const invoice = await bill(line, 10, '100')

      await sell('REBATE', id, 4)
      await credit(invoice, 0, '200')
      const [row] = await sql(`SELECT "capitalMinor","inStockMinor","soldMinor" FROM ${t('supplier_credit_note_lines')} WHERE "unitId"=:id`, { id })

      expect(row).toEqual({ capitalMinor: 20000, inStockMinor: 12000, soldMinor: 8000 })
      expect(await lotCost(id)).toEqual(['80.00', 'FINAL'])
    })

    it('la rebaja posterior a una devolución se reparte entre las que quedaron: 10 × 100, vuelven 4, rebaja 120 → 80', async () => {
      const id = await product()
      const invoice = await bill((await receive(id, 10, '100')).lines[0].id, 10, '100')

      await credit(invoice, 4)
      await credit(invoice, 0, '120')
      expect(await lotCost(id)).toEqual(['80.00', 'FINAL'])
    })

    it('la devolución posterior a una rebaja no la vuelve a restar: 10 × 100, rebaja 200, vuelven 4 → 80', async () => {
      const id = await product()
      const invoice = await bill((await receive(id, 10, '100')).lines[0].id, 10, '100')

      await credit(invoice, 0, '200')
      await credit(invoice, 4)
      expect(await lotCost(id)).toEqual(['80.00', 'FINAL'])
    })

    it('una rebaja mayor que lo que queda facturado deja el costo en 0, nunca negativo: vuelven 4 acreditadas por 100 y rebaja 900', async () => {
      const id = await product()
      const invoice = await bill((await receive(id, 10, '100')).lines[0].id, 10, '100')

      await credit(invoice, 4, '100')
      await credit(invoice, 0, '900')
      expect(await lotCost(id)).toEqual(['0.00', 'FINAL'])
    })
  })

  it('la conciliación contable no encuentra diferencias entre kardex, existencias, costo y lotes', async () => {
    const { runAccountingDiagnostics } = require('@modules/accounting/infrastructure/accounting-integrity')
    const lotsMismatch = async () => (JSON.stringify(await runAccountingDiagnostics(db(), { schema: sandbox.db.tenant, idStore: STORE })).match(/lots:[\w-]+/g) ?? [])

    expect(await lotsMismatch()).toEqual([])
    // Control: un lote alterado por fuera sí se detecta.
    const id = await mixed()

    await db().query(`UPDATE ${t('inventory_lots')} SET "qtyOnHand"=9 WHERE "unitId"=:id AND "origin"='PRODUCTION'`, { replacements: { id } })
    expect(await lotsMismatch()).toEqual([`lots:${id}`])
    await adjust(id, 14)
    expect(await lotsMismatch()).toEqual([])
  })

  it('plato con receta: los insumos salen de sus lotes por orden de entrada; ya preparado, cancelar no los devuelve', async () => {
    const { SequelizeRecipeRepository } = require('@modules/recipes/infrastructure/recipe.repository')
    const flour = await mixed()
    const plate = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: `Plato ${++seq}`, pCode: `PL${seq}`, ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: false, stock: 0 })).get('pId'))

    await new SequelizeRecipeRepository(STORE).save(plate, [{ ingredientId: flour, qty: 6 }], actor.id)
    await sell('PLATO', plate, 2)
    expect(await quantities(flour)).toEqual([['PRODUCTION', 0], ['PURCHASE', 3]])
    await reconciled(flour)
    await cancellations().request({ saleReference: 'PLATO', disposition: 'NO_STOCK', cashSessionId: sessionId, reason: 'Error', idempotencyKey: `can-${++seq}` })
    expect(await quantities(flour)).toEqual([['PRODUCTION', 0], ['PURCHASE', 3]])
    await reconciled(flour)
  })

  it('complemento con inventario: entra, se vende con su plato y vuelve a su lote', async () => {
    const host = await product(20)
    const exPid = String((await sandbox.db.models.ProductExtra.schema(sandbox.db.tenant).create({ pId: host, extraName: 'Queso', extraPrice: 1000, exState: 1, state: 1, manageStock: true, stock: 0, idStore: STORE })).get('exPid'))
    const received = await purchases().Mutation.receiveGoods(null, { idempotencyKey: `extra-key-${++seq}`, input: { thirdPartyId: supplierId, lines: [{ unitType: 'EXTRA', unitId: exPid, qty: 8, unitCost: '300' }] } }, context())

    expect(received).toMatchObject({ success: true })
    const total = (PRICE + 3000).toFixed(2)

    expect(await orders().Mutation.registerSalesStore(null, {
      input: [{ pId: host, shoppingCartRefCode: 'CART-EXTRA', refCodePid: 'REF-EXTRA', cantProducts: 1, comments: '', dataOptional: [], dataExtra: [{ pId: host, exPid, exState: 1, extraName: 'Queso', extraPrice: 1000, quantity: 3, newExtraPrice: 3000 }] }],
      pCodeRef: 'EXTRA', shoppingCartRefCode: 'CART-EXTRA', payId: methodId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE + 3000,
      paymentInput: { methodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: 'pay-EXTRA', confirmed: true }
    }, context())).toMatchObject({ success: true })
    expect(await quantities(exPid)).toEqual([['PURCHASE', 5]])
    await refund('EXTRA', 1)
    expect(await quantities(exPid)).toEqual([['PURCHASE', 8]])
    const [row] = await sql(`SELECT "stock" FROM ${t('products_extras')} WHERE "exPid"=:exPid`, { exPid })

    expect(Number(row.stock)).toBe(8)
  })

  it('recepciones parciales de una orden: un lote por entrega, cada uno con su costo', async () => {
    const id = await product()
    const { order } = await purchases().Mutation.createPurchaseOrder(null, { idempotencyKey: `po-key-${++seq}`, input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: id, qty: 10, unitPrice: '1000' }] } }, context())

    expect(await purchases().Mutation.approvePurchaseOrder(null, { id: order.id }, context())).toMatchObject({ success: true })
    const part = async (qty: number, unitCost: string) => await purchases().Mutation.receiveGoods(null, { idempotencyKey: `part-key-${++seq}`, input: { thirdPartyId: supplierId, purchaseOrderId: order.id, lines: [{ purchaseOrderLineId: order.lines[0].id, unitType: 'PRODUCT', unitId: id, qty, unitCost }] } }, context())

    expect(await part(4, '1000')).toMatchObject({ success: true })
    expect(await part(6, '1200')).toMatchObject({ success: true })
    expect((await lots(id)).map(lot => [lot.qtyOnHand, lot.unitCostMinor])).toEqual([[4, 100000], [6, 120000]])
    await sell('PARCIAL', id, 5)
    expect(await quantities(id)).toEqual([['PURCHASE', 0], ['PURCHASE', 5]])
    await reconciled(id)
  })

  it('anular una recepción: ya vendida se rechaza; apartada en una mesa, la cuenta pasa a otro lote', async () => {
    const id = await product(); const receipt = await receive(id, 5)

    await sell('YA-VENDIDA', id, 1)
    const before = await lots(id)

    expect(await purchases().Mutation.reverseGoodsReceipt(null, { id: receipt.id, reason: 'Duplicada' }, context())).toMatchObject({ success: false })
    expect(await lots(id)).toEqual(before)

    const other = await mixed()
    const second = await receive(other, 5)
    const { TableSessionService } = require('../../tables/application/table-sessions.service')
    const { SequelizeTableSessionRepository } = require('../../tables/infrastructure/repositories/sequelize-table-session.repository')
    const { SequelizeSessionCatalog } = require('../../tables/infrastructure/catalog/sequelize-session-catalog')
    const tabs = new TableSessionService(STORE, new SequelizeTableSessionRepository(STORE), new SequelizeSessionCatalog(STORE), { publish: () => undefined })
    const tableId = '55555555-5555-4555-8555-555555555555'; const now = new Date().toISOString()

    await db().query(`INSERT INTO ${t('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt") VALUES (:tableId,'Mesa L',4,'Salón',1,:now,:now)`, { replacements: { tableId, now } })
    const { session } = await tabs.open({ tableId }, actor)
    const [chosen] = (await lots(other)).filter(lot => lot.receiptLineId === second.lines[0].id)

    await tabs.addItems({ sessionId: session.sessionId, items: [{ pId: other, quantity: 3, stockOrigin: `LOT:${chosen.id}` }] }, actor)
    const result = await purchases().Mutation.reverseGoodsReceipt(null, { id: second.id, reason: 'Duplicada' }, context())

    expect(result).toMatchObject({ success: true })
    const [held] = await sql(`SELECT SUM(a."qty") AS "qty",SUM(CASE WHEN a."lotId"=:lot THEN a."qty" ELSE 0 END) AS "gone" FROM ${t('inventory_lot_allocations')} a JOIN ${t('inventory_reservations')} r ON r."reservationId"=a."reservationId" AND r."status"='ACTIVE' WHERE a."unitId"=:other`, { other, lot: chosen.id })

    expect(held).toMatchObject({ qty: 3, gone: 0 })
    await reconciled(other)
    const [over] = await sql(`SELECT COUNT(l."id") AS "n" FROM ${t('inventory_lots')} l WHERE l."unitId"=:other AND (SELECT COALESCE(SUM(a."qty"),0) FROM ${t('inventory_lot_allocations')} a JOIN ${t('inventory_reservations')} r ON r."reservationId"=a."reservationId" AND r."status"='ACTIVE' WHERE a."lotId"=l."id")>l."qtyOnHand"`, { other })

    expect(Number(over.n)).toBe(0)
  })

  it('el informe exportable por origen trae las mismas cifras que la pantalla y exige finanzas', async () => {
    const { ReportDataService } = require('@modules/reports/infrastructure/data/report-data.service')
    const { canAccessReport } = require('@modules/reports/domain/catalog/report-catalog')
    const id = await mixed()

    await sell('EXPORT', id, 12)
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date())
    const table = await new ReportDataService(sandbox.db.tenant).build('inventory.byOrigin', day, day, 'America/Bogota')
    const from = new Date(`${day}T00:00:00-05:00`)
    const screen = await inventory().Query.inventoryOriginReport(null, { from: from.toISOString(), to: new Date(from.getTime() + 86_400_000).toISOString() }, context())

    expect(table.rows.map((row: any) => [row.entered, row.sold, row.otherOut, row.onHand, row.soldCost]))
      .toEqual(screen.rows.map((row: any) => [row.entered, row.sold, row.otherOut, row.onHand, row.soldCost === null ? null : Number(row.soldCost)]))
    expect(table.rows).toEqual(expect.arrayContaining([expect.objectContaining({ origin: 'Comprado a un proveedor', supplier: 'Distribuidora Andina' })]))
    for (const row of table.rows) expect(Object.keys(row).sort()).toEqual(table.columns.map((column: any) => column.key).sort())
    expect(canAccessReport({ inventory: ['read'], products: ['read'] }, 'inventory.byOrigin')).toBe(false)
    expect(canAccessReport({ finance: ['read'] }, 'inventory.byOrigin')).toBe(true)
  })

  const measured = process.env.POS_LOTS_BENCH === '1' ? it : it.skip

  measured('rendimiento con 200.000 movimientos y 5.000 lotes', async () => {
    const id = await mixed()

    await db().query(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<200000)
      INSERT INTO ${t('stock_history')} ("id","pId","delta","type","createdAt","updatedAt") SELECT 'b'||i,:id,0,'ADJUST',strftime('%Y-%m-%d %H:%M:%f',1700000000+i*60,'unixepoch')||' +00:00','2026-01-01' FROM n`, { replacements: { id } })
    await db().query(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<5000)
      INSERT INTO ${t('inventory_lots')} ("id","idStore","unitType","unitId","origin","qtyInitial","qtyOnHand","blockedQty","receivedAtMs") SELECT 'l'||i,'${STORE}','PRODUCT',:id,'PURCHASE',1,0,0,i FROM n`, { replacements: { id } })
    const time = async (label: string, run: () => Promise<unknown>) => { const at = performance.now()

 await run()

 return `${label}: ${(performance.now() - at).toFixed(1)} ms` }
    const results = [
      await time('movimientos', async () => await inventory().Query.inventoryMovements(null, { unitId: id, first: 20 }, context())),
      await time('lotes', async () => await inventory().Query.inventoryLots(null, { unitId: id }, context())),
      await time('venta', async () => await sell('BENCH', id, 3)),
      await time('reporte', async () => await inventory().Query.inventoryOriginReport(null, { from: '2020-01-01T00:00:00Z', to: '2100-01-01T00:00:00Z' }, context()))
    ]

    process.stderr.write(`BENCH ${results.join(' · ')}\n`)
  })
})
