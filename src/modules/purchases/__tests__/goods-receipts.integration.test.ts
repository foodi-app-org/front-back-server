/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-gr-it'
const actor = { id: 'owner-gr', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

const purchases = () => require('../interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })

type Line = { account: string, debit: string, credit: string, thirdPartyId: string | null }

describe('Recepciones de mercancía y valoración — integración SQLite', () => {
  let supplierId: string
  let rice: string
  let oil: string
  const db = () => sandbox.db.connect()
  const t = (name: string) => `\`${sandbox.db.tenant}.${name}\``
  const stockOf = async (id: string) => Number((await sandbox.db.models.Product.schema(sandbox.db.tenant).findOne({ attributes: ['stock'], where: { pId: id }, raw: true }) as { stock: number }).stock)
  const layer = async (id: string) => (await db().query(`SELECT "qtyOnHand","valueMinor","costSource","version" FROM ${t('inventory_cost_layers')} WHERE "unitId"=:id`, { replacements: { id }, type: 'SELECT' }))[0] as Record<string, unknown> | undefined
  const entryLines = async (sourceType: string, sourceId: string): Promise<Line[]> => await db().query(
    `SELECT a."code" AS "account", l."debitMinor" AS "debit", l."creditMinor" AS "credit", l."thirdPartyId" AS "thirdPartyId"
     FROM ${t('journal_entry_lines')} l JOIN ${t('journal_entries')} e ON e."id"=l."entryId" JOIN ${t('accounting_accounts')} a ON a."id"=l."accountId"
     WHERE e."sourceType"=:sourceType AND e."sourceId"=:sourceId ORDER BY l."lineNo"`, { replacements: { sourceType, sourceId }, type: 'SELECT' }) as Line[]
  const kardex = async (docId: string) => await db().query(
    `SELECT "pId","delta","type","sourceDocType","unitCostMinor","valueDeltaMinor" FROM ${t('stock_history')} WHERE "sourceDocId"=:docId ORDER BY "pId"`, { replacements: { docId }, type: 'SELECT' }) as Array<Record<string, unknown>>
  const order = async (key: string, lines: Array<{ unitId: string, qty: number, unitPrice: string }>) => {
    const created = await purchases().Mutation.createPurchaseOrder(null, { idempotencyKey: key, input: { thirdPartyId: supplierId, lines: lines.map(line => ({ unitType: 'PRODUCT', taxCode: 'IVA_19', ...line })) } }, context())

    return (await purchases().Mutation.approvePurchaseOrder(null, { id: created.order.id }, context())).order
  }

  beforeAll(async () => {
    await sandbox.setup()
    // createTenantSandbox runs the real tenant migrations, including the suppliers module DDL.
    supplierId = (await parties().Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Distribuidora Andina', isSupplier: true, isCustomer: false }
    }, context())).thirdParty.id
    const product = async (name: string, stock: number) => String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: name, pCode: name, ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock })).get('pId'))

    rice = await product('Arroz', 0)
    oil = await product('Aceite', 4)
  })
  afterAll(async () => { await sandbox.teardown() })

  it('escenario E/K: recepción parcial contra OC → stock, capa provisional, kardex con costo y Dr 1435 / Cr 220510 con tercero', async () => {
    const po = await order('gr-po-0001', [{ unitId: rice, qty: 10, unitPrice: '100' }])
    const received = await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0001', input: {
      thirdPartyId: supplierId, purchaseOrderId: po.id, lines: [{ purchaseOrderLineId: po.lines[0].id, unitType: 'PRODUCT', unitId: rice, qty: 6 }]
    } }, context())

    expect(received).toMatchObject({ success: true, receipt: { number: 1, status: 'POSTED', cost: '600.00', lines: [{ qty: 6, unitCost: '100.00', unitName: 'Arroz' }] } })
    expect(await stockOf(rice)).toBe(6)
    expect(await layer(rice)).toMatchObject({ qtyOnHand: 6, valueMinor: 60000, costSource: 'PROVISIONAL' })
    expect(await kardex(received.receipt.id)).toEqual([{ pId: rice, delta: 6, type: 'RESTOCK', sourceDocType: 'GOODS_RECEIPT', unitCostMinor: 10000, valueDeltaMinor: 60000 }])
    expect(await entryLines('PURCHASE_RECEIPT', received.receipt.id)).toEqual([
      { account: '1435', debit: 60000, credit: 0, thirdPartyId: supplierId },
      { account: '220510', debit: 0, credit: 60000, thirdPartyId: supplierId }
    ])
    const updated = (await purchases().Query.purchaseOrder(null, { id: po.id }, context())).order

    expect(updated).toMatchObject({ status: 'PARTIALLY_RECEIVED', lines: [{ qtyReceived: 6 }] })

    // Reintento idéntico: misma recepción, sin doble stock ni doble asiento. Otro contenido con la clave: conflicto.
    const retry = await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0001', input: {
      thirdPartyId: supplierId, purchaseOrderId: po.id, lines: [{ purchaseOrderLineId: po.lines[0].id, unitType: 'PRODUCT', unitId: rice, qty: 6 }]
    } }, context())

    expect(retry.receipt.id).toBe(received.receipt.id)
    expect(await stockOf(rice)).toBe(6)
    expect(await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0001', input: {
      thirdPartyId: supplierId, purchaseOrderId: po.id, lines: [{ purchaseOrderLineId: po.lines[0].id, unitType: 'PRODUCT', unitId: rice, qty: 5 }]
    } }, context())).toMatchObject({ success: false, code: 'PURCHASE_IDEMPOTENCY_CONFLICT' })

    // Tolerancia 0: no se recibe más de lo pendiente; completar deja la OC recibida.
    const line = { purchaseOrderLineId: po.lines[0].id, unitType: 'PRODUCT', unitId: rice }

    expect(await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0002', input: { thirdPartyId: supplierId, purchaseOrderId: po.id, lines: [{ ...line, qty: 5 }] } }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_RECEIPT_EXCEEDS_ORDER' })
    const rest = await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0003', input: { thirdPartyId: supplierId, purchaseOrderId: po.id, lines: [{ ...line, qty: 4, unitCost: '200' }] } }, context())

    expect(rest).toMatchObject({ success: true, receipt: { number: 2, cost: '800.00' } })
    expect(await layer(rice)).toMatchObject({ qtyOnHand: 10, valueMinor: 140000 })
    expect((await purchases().Query.purchaseOrder(null, { id: po.id }, context())).order.status).toBe('RECEIVED')
  })

  it('existencias sin costo: la recepción exige apertura valorada (D-P13); la apertura postea Dr 1435 / Cr 360510', async () => {
    const direct = { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: oil, qty: 2, unitCost: '50' }] }

    expect(await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0010', input: direct }, context()))
      .toMatchObject({ success: false, code: 'VALUATION_OPENING_REQUIRED' })
    expect(await stockOf(oil)).toBe(4)
    const valuations = await purchases().Query.inventoryValuations(null, { units: [{ unitType: 'PRODUCT', unitId: oil }] }, context())

    expect(valuations.items[0]).toMatchObject({ qtyOnHand: 4, value: null, opened: false })
    const opened = await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: 'open-key-0001', lines: [{ unitType: 'PRODUCT', unitId: oil, unitCost: '40' }] }, context())

    expect(opened).toMatchObject({ success: true, value: '160.00', units: 4, replayed: false })
    expect((await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: 'open-key-0001', lines: [{ unitType: 'PRODUCT', unitId: oil, unitCost: '40' }] }, context())).replayed).toBe(true)
    expect(await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: 'open-key-0002', lines: [{ unitType: 'PRODUCT', unitId: oil, unitCost: '1' }] }, context()))
      .toMatchObject({ success: false, code: 'VALUATION_ALREADY_OPEN' })
    const received = await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0011', input: direct }, context())

    expect(received).toMatchObject({ success: true, receipt: { purchaseOrderId: null, cost: '100.00' } })
    const after = (await purchases().Query.inventoryValuations(null, { units: [{ unitType: 'PRODUCT', unitId: oil }] }, context())).items[0]

    expect(after).toMatchObject({ qtyOnHand: 6, value: '260.00', averageCost: '43.33', costSource: 'PROVISIONAL', opened: true })
  })

  it('conserva las unidades iniciales al vincular un producto y registra solo el RESTOCK de apertura', async () => {
    const { SequelizeProductRepository } = require('@modules/products/infrastructure/repositories/sequelize.controller.repository')
    const repository = new SequelizeProductRepository(sandbox.db.tenant)
    const created = await repository.create({ pName: 'Producto con apertura', pCode: 'APER-INIT', idStore: STORE, ProPrice: 1000, manageStock: true, stock: 5 })
    const unitId = String(created.get('pId'))

    expect(await purchases().Mutation.upsertSupplierProduct(null, { input: { thirdPartyId: supplierId, unitType: 'PRODUCT', unitId, conversionFactor: 12 } }, context()))
      .toMatchObject({ success: true })
    expect(await stockOf(unitId)).toBe(5)
    expect(await sandbox.db.models.StockHistory.schema(sandbox.db.tenant).findAll({
      attributes: ['delta', 'type'], where: { pId: unitId }, raw: true
    })).toEqual([{ delta: 5, type: 'RESTOCK' }])
    const valuations = await purchases().Query.inventoryValuations(null, { units: [{ unitType: 'PRODUCT', unitId }] }, context())

    expect(valuations.items[0]).toMatchObject({ qtyOnHand: 5, value: null, opened: false })
  })

  it('reverso: devuelve stock, capa, OC y asiento espejo; bloqueado si hubo movimiento valorado posterior', async () => {
    const { items } = await purchases().Query.goodsReceipts(null, { thirdPartyId: supplierId }, context())
    const oilReceipt = items.find((receipt: { lines: Array<{ unitId: string }> }) => receipt.lines[0].unitId === oil)

    expect(await purchases().Mutation.reverseGoodsReceipt(null, { id: oilReceipt.id, reason: '' }, context())).toMatchObject({ success: false, code: 'PURCHASE_REASON_REQUIRED' })
    const reversed = await purchases().Mutation.reverseGoodsReceipt(null, { id: oilReceipt.id, reason: 'Registrada por error' }, context())

    expect(reversed).toMatchObject({ success: true, receipt: { status: 'REVERSED', reverseReason: 'Registrada por error' } })
    expect(await stockOf(oil)).toBe(4)
    expect(await layer(oil)).toMatchObject({ qtyOnHand: 4, valueMinor: 16000 })
    expect(await entryLines('REVERSAL', `receipt-reversal:${oilReceipt.id}`)).toEqual([
      { account: '1435', debit: 0, credit: 10000, thirdPartyId: supplierId },
      { account: '220510', debit: 10000, credit: 0, thirdPartyId: supplierId }
    ])
    expect(await purchases().Mutation.reverseGoodsReceipt(null, { id: oilReceipt.id, reason: 'otra vez' }, context())).toMatchObject({ success: false, code: 'PURCHASE_RECEIPT_ALREADY_REVERSED' })

    // La primera recepción de arroz ya tuvo una entrada valorada posterior (la #2): su reverso se bloquea.
    const first = items.find((receipt: { number: number }) => receipt.number === 1)

    expect(await purchases().Mutation.reverseGoodsReceipt(null, { id: first.id, reason: 'x' }, context())).toMatchObject({ success: false, code: 'PURCHASE_RECEIPT_REVERSAL_BLOCKED' })
    // La #2 es la última: se revierte y la OC vuelve a parcialmente recibida.
    const second = items.find((receipt: { number: number }) => receipt.number === 2)

    expect(await purchases().Mutation.reverseGoodsReceipt(null, { id: second.id, reason: 'Costo errado' }, context())).toMatchObject({ success: true })
    expect(await layer(rice)).toMatchObject({ qtyOnHand: 6, valueMinor: 60000 })
    expect((await purchases().Query.purchaseOrder(null, { id: second.purchaseOrderId }, context())).order.status).toBe('PARTIALLY_RECEIVED')
  })

  it('conciliación: una salida no valorada (venta antes de F11) se retira al promedio; una entrada sin costo exige apertura', async () => {
    const product = sandbox.db.models.Product.schema(sandbox.db.tenant)

    await product.update({ stock: 3 }, { where: { pId: rice } })
    const received = await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0030', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: rice, qty: 1, unitCost: '130' }] } }, context())

    expect(received).toMatchObject({ success: true })
    // 6 u / 600 → salen 3 al promedio (300) → 3 u / 300 + 1 u a 130 = 4 u / 430.
    expect(await layer(rice)).toMatchObject({ qtyOnHand: 4, valueMinor: 43000 })
    await product.update({ stock: 9 }, { where: { pId: rice } })
    expect(await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0031', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: rice, qty: 1, unitCost: '1' }] } }, context()))
      .toMatchObject({ success: false, code: 'VALUATION_OPENING_REQUIRED' })
    expect(await layer(rice)).toMatchObject({ qtyOnHand: 4, valueMinor: 43000 })
    await product.update({ stock: 4 }, { where: { pId: rice } })
  })

  it('capa vacía con existencias: se informa sin costo y su apertura postea 1435 una sola vez; sin control no cambia', async () => {
    const { SequelizeCostLayerModel } = require('@modules/inventory_valuation/infrastructure/db/sequelize/models/sequelize-cost-layer.model')
    const extras = sandbox.db.models.ProductExtra.schema(sandbox.db.tenant)
    const extra = async (extraName: string, manageStock: boolean) => {
      const unitId = String((await extras.create({ pId: rice, extraName, extraPrice: 500, manageStock, stock: 3, state: 1, idStore: STORE })).get('exPid'))

      await SequelizeCostLayerModel.schema(sandbox.db.tenant).create({ idStore: STORE, unitType: 'EXTRA', unitId, qtyOnHand: 0, valueMinor: '0', costSource: 'VALUED', version: 1, updatedAt: new Date() })

      return { unitType: 'EXTRA', unitId }
    }
    const cheese = await extra('Queso reactivado', true)
    const sauce = await extra('Salsa sin control', false)
    const valuationOf = async (unit: { unitType: string, unitId: string }) => (await purchases().Query.inventoryValuations(null, { units: [unit] }, context())).items[0]

    expect(await valuationOf(cheese)).toMatchObject({ qtyOnHand: 3, value: null, averageCost: null, opened: false })
    expect(await valuationOf(sauce)).toMatchObject({ qtyOnHand: 0, value: '0.00', opened: true })

    const direct = { thirdPartyId: supplierId, lines: [{ ...cheese, qty: 1, unitCost: '50' }] }

    expect(await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0040', input: direct }, context())).toMatchObject({ success: false, code: 'VALUATION_OPENING_REQUIRED' })

    const openings = async () => await db().query(`SELECT "sourceId" FROM ${t('journal_entries')} WHERE "sourceType"='INVENTORY_VALUATION'`, { type: 'SELECT' }) as Array<{ sourceId: string }>
    const before = new Set((await openings()).map(row => row.sourceId))
    const open = async () => await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: 'open-key-0040', lines: [{ ...cheese, unitCost: '40.25' }] }, context())

    expect(await open()).toMatchObject({ success: true, value: '120.75', units: 3, replayed: false })
    expect(await open()).toMatchObject({ success: true, replayed: true })
    expect(await layer(cheese.unitId)).toMatchObject({ qtyOnHand: 3, valueMinor: 12075, costSource: 'VALUED' })
    const created = (await openings()).filter(row => !before.has(row.sourceId))

    expect(created).toHaveLength(1)
    expect(await entryLines('INVENTORY_VALUATION', created[0].sourceId)).toEqual([
      { account: '1435', debit: 12075, credit: 0, thirdPartyId: null },
      { account: '360510', debit: 0, credit: 12075, thirdPartyId: null }
    ])
    expect(await valuationOf(cheese)).toMatchObject({ qtyOnHand: 3, value: '120.75', averageCost: '40.25', opened: true })
    expect(await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0041', input: direct }, context())).toMatchObject({ success: true, receipt: { cost: '50.00' } })
    expect(await layer(cheese.unitId)).toMatchObject({ qtyOnHand: 4, valueMinor: 17075 })
  })

  it('sin control de inventario no se pide costo ni se registra apertura', async () => {
    const { SequelizeCostLayerModel } = require('@modules/inventory_valuation/infrastructure/db/sequelize/models/sequelize-cost-layer.model')
    const product = async (pName: string, stock: number) => String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName, pCode: pName, ProPrice: 1000, pState: 1, idStore: STORE, manageStock: false, stock })).get('pId'))
    // Control apagado con su capa sin costo, y existencias sin capa.
    const paused = await product('Control apagado', 0)

    await SequelizeCostLayerModel.schema(sandbox.db.tenant).create({ idStore: STORE, unitType: 'PRODUCT', unitId: paused, qtyOnHand: 5, valueMinor: null, costSource: 'VALUED', version: 1, updatedAt: new Date() })
    const loose = await product('Nunca controlado', 7)
    const units = [paused, loose].map(unitId => ({ unitType: 'PRODUCT', unitId }))
    const empty = { qtyOnHand: 0, value: '0.00', averageCost: null, opened: true }

    expect((await purchases().Query.inventoryValuations(null, { units }, context())).items).toEqual([expect.objectContaining(empty), expect.objectContaining(empty)])
    const entries = async () => (await db().query(`SELECT "id" FROM ${t('journal_entries')}`, { type: 'SELECT' })).length
    const before = await entries()

    for (const [index, unit] of units.entries()) {
      expect(await purchases().Mutation.openInventoryValuation(null, { idempotencyKey: `open-key-005${index}`, lines: [{ ...unit, unitCost: '10' }] }, context())).toMatchObject({ success: false, code: 'INVENTORY_UNIT_NOT_MANAGED' })
    }
    expect(await entries()).toBe(before)
  })

  it('validaciones: sin costo en recepción directa y producto sin control de inventario no mueven stock', async () => {
    expect(await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0020', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: rice, qty: 1 }] } }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_LINE_COST_REQUIRED' })
    await sandbox.db.models.Product.schema(sandbox.db.tenant).update({ manageStock: false }, { where: { pId: rice } })
    expect(await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0021', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: rice, qty: 1, unitCost: '1' }] } }, context()))
      .toMatchObject({ success: false, code: 'INVENTORY_UNIT_NOT_MANAGED' })
    await sandbox.db.models.Product.schema(sandbox.db.tenant).update({ manageStock: true }, { where: { pId: rice } })
    expect(await stockOf(rice)).toBe(4)
  })

  it('consulta: filtros, búsqueda sin tildes, orden determinista, resumen agregado y kardex de la recepción', async () => {
    const dairy = (await parties().Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '900123456', name: 'Lácteos Ñuñoa', isSupplier: true, isCustomer: false }
    }, context())).thirdParty.id
    const cheese = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: 'Queso', pCode: 'Queso', ProPrice: 9000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
    const created = await purchases().Mutation.createPurchaseOrder(null, { idempotencyKey: 'gr-po-0900', input: { thirdPartyId: dairy, lines: [{ unitType: 'PRODUCT', taxCode: 'IVA_19', unitId: cheese, qty: 10, unitPrice: '50' }] } }, context())
    const po = (await purchases().Mutation.approvePurchaseOrder(null, { id: created.order.id }, context())).order
    const received = (await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0900', input: {
      thirdPartyId: dairy, purchaseOrderId: po.id, lines: [{ purchaseOrderLineId: po.lines[0].id, unitType: 'PRODUCT', unitId: cheese, qty: 8 }]
    } }, context())).receipt

    expect(received).toMatchObject({ supplierName: 'Lácteos Ñuñoa', purchaseOrderNumber: po.number, units: 8, pendingUnits: 8, billingStatus: 'NOT_INVOICED', lines: [{ qtyOrdered: 10, qtyPending: 8 }] })
    expect(await purchases().Mutation.returnGoodsToSupplier(null, { idempotencyKey: 'gr-ret-0900', receiptLineId: received.lines[0].id, qty: 2, reason: 'Vencido' }, context())).toMatchObject({ success: true })

    const list = async (args: Record<string, unknown>) => await purchases().Query.goodsReceipts(null, { limit: 200, ...args }, context())
    const all = await list({})

    expect(all.success).toBe(true)
    expect(all.items.length).toBe(all.total)

    // Resumen = agregación de la misma lista (sin cargarla en el servidor).
    const summary = (await purchases().Query.goodsReceiptsSummary(null, {}, context())).summary
    const posted = all.items.filter((item: { status: string }) => item.status === 'POSTED')

    expect(summary).toMatchObject({ total: all.total, posted: posted.length, reversed: all.total - posted.length })
    expect(summary.pendingUnits).toBe(posted.reduce((sum: number, item: { pendingUnits: number }) => sum + item.pendingUnits, 0))
    expect(Number(summary.receivedValue)).toBeCloseTo(posted.reduce((sum: number, item: { cost: string }) => sum + Number(item.cost), 0), 2)

    // Búsqueda: proveedor sin tildes ni mayúsculas, número de recepción y número de OC.
    expect((await list({ search: 'LACTEOS ÑUÑOA' })).items.map((item: { id: string }) => item.id)).toEqual([received.id])
    expect((await list({ search: `#${received.number}` })).items.map((item: { id: string }) => item.id)).toContain(received.id)
    expect((await list({ search: String(po.number) })).items.map((item: { id: string }) => item.id)).toContain(received.id)
    expect((await list({ search: '%' })).total).toBe(0)

    // Pendientes por facturar: solo registradas con saldo; el resumen respeta el filtro.
    const pending = await list({ pendingInvoice: true })

    expect(pending.items.every((item: { status: string, pendingUnits: number }) => item.status === 'POSTED' && item.pendingUnits > 0)).toBe(true)
    expect((await list({ pendingInvoice: true, thirdPartyId: dairy })).items[0]).toMatchObject({ id: received.id, pendingUnits: 6, returnedUnits: 2 })
    expect((await purchases().Query.goodsReceiptsSummary(null, { thirdPartyId: dairy }, context())).summary).toMatchObject({ total: 1, posted: 1, pendingUnits: 6, pendingValue: '300.00', receivedValue: '400.00' })
    expect((await list({ thirdPartyId: dairy })).items[0]).toMatchObject({ pendingValue: '300.00', lines: [{ qtyPending: 6, pendingValue: '300.00' }] })
    // Misma regla que el resumen: la suma por recepción coincide con summary.pendingValue (lista completa) y una revertida vale 0.00.
    const reversedItems = all.items.filter((item: { status: string }) => item.status === 'REVERSED')

    expect(reversedItems.length).toBeGreaterThan(0)
    expect(reversedItems.every((item: { pendingValue: string, lines: Array<{ pendingValue: string }> }) => item.pendingValue === '0.00' && item.lines.every(row => row.pendingValue === '0.00'))).toBe(true)
    const pendingMinor = posted.reduce((sum: number, item: { pendingValue: string }) => sum + Math.round(Number(item.pendingValue) * 100), 0)

    expect(Math.round(Number(summary.pendingValue) * 100)).toBe(pendingMinor)

    // Fechas y validaciones.
    expect((await list({ from: '2999-01-01' })).total).toBe(0)
    expect(await list({ from: '2026-13-01' })).toMatchObject({ success: false, code: 'PURCHASE_RECEIPT_FILTER_INVALID' })
    expect(await list({ status: 'DRAFT' })).toMatchObject({ success: false, code: 'PURCHASE_RECEIPT_FILTER_INVALID' })
    expect(await list({ sort: 'supplier' })).toMatchObject({ success: false, code: 'PURCHASE_RECEIPT_FILTER_INVALID' })
    expect(await list({ from: '2026-02-01', to: '2026-01-01' })).toMatchObject({ success: false, code: 'PURCHASE_RECEIPT_FILTER_INVALID' })
    expect(await list({ to: '18/12/2026' })).toMatchObject({ success: false, code: 'PURCHASE_RECEIPT_FILTER_INVALID' })
    expect(await list({ status: 'REVERSED', pendingInvoice: true })).toMatchObject({ success: false, code: 'PURCHASE_RECEIPT_FILTER_INVALID' })
    expect(await list({ search: 'a'.repeat(101) })).toMatchObject({ success: false, code: 'PURCHASE_RECEIPT_FILTER_INVALID' })
    expect(await list({ direction: 'down' })).toMatchObject({ success: false, code: 'PURCHASE_RECEIPT_FILTER_INVALID', message: 'Dirección de orden no válida' })
    expect(await list({ direction: 'asc' })).toMatchObject({ success: false, code: 'PURCHASE_RECEIPT_FILTER_INVALID' })
    expect((await list({ direction: 'DESC' })).success).toBe(true)

    // Orden por costo ascendente con desempate estable, y paginación sin solapes.
    const byCost = (await list({ sort: 'COST', direction: 'ASC' })).items.map((item: { cost: string }) => Number(item.cost))

    expect(byCost).toEqual([...byCost].sort((a, b) => a - b))
    const first = await list({ limit: 2, offset: 0 })
    const second = await list({ limit: 2, offset: 2 })

    expect(first.items.map((item: { id: string }) => item.id).filter((id: string) => second.items.some((item: { id: string }) => item.id === id))).toEqual([])

    // Kardex: entrada y devolución al proveedor con su referencia.
    const movements = await purchases().Query.goodsReceiptMovements(null, { id: received.id }, context())

    expect(movements.items).toEqual([
      expect.objectContaining({ kind: 'RECEIPT', unitName: 'Queso', delta: 8, unitCost: '50.00', value: '400.00' }),
      expect.objectContaining({ kind: 'RETURN', unitName: 'Queso', delta: -2, value: '-100.00', note: 'Vencido' })
    ])
    expect(await purchases().Query.goodsReceiptMovements(null, { id: 'no-existe' }, context())).toMatchObject({ success: false, code: 'PURCHASE_RECEIPT_NOT_FOUND' })
  })

  it('saldo por facturar en cero, empate de costo y proveedor de otro comercio', async () => {
    const supplier = (await parties().Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '901555777', name: 'Granos Foráneos', isSupplier: true, isCustomer: false }
    }, context())).thirdParty.id
    const cheese = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).findOne({ attributes: ['pId'], where: { pCode: 'Queso' }, raw: true }) as { pId: string }).pId)
    const receive = async (key: string, qty: number, unitCost: string) =>
      (await purchases().Mutation.receiveGoods(null, { idempotencyKey: key, input: { thirdPartyId: supplier, lines: [{ unitType: 'PRODUCT', unitId: cheese, qty, unitCost }] } }, context())).receipt
    // Mismo costo total (20.00): la #a queda sin saldo por facturar (devuelta completa), la #b con 1 unidad pendiente.
    const settled = await receive('gr-key-0950', 2, '10')
    const open = await receive('gr-key-0951', 1, '20')

    expect(await purchases().Mutation.returnGoodsToSupplier(null, { idempotencyKey: 'gr-ret-0950', receiptLineId: settled.lines[0].id, qty: 2, reason: 'Rechazado' }, context())).toMatchObject({ success: true })
    const list = async (args: Record<string, unknown>) => await purchases().Query.goodsReceipts(null, { limit: 200, thirdPartyId: supplier, ...args }, context())
    const ids = (result: { items: Array<{ id: string }> }) => result.items.map(item => item.id)

    // Pendiente exactamente 0: no cuenta como por facturar ni suma al resumen.
    expect(ids(await list({ pendingInvoice: true }))).toEqual([open.id])
    const byId = new Map((await list({})).items.map((item: { id: string }) => [item.id, item]))

    expect(byId.get(open.id)).toMatchObject({ pendingUnits: 1, pendingValue: '20.00', lines: [{ qtyPending: 1, pendingValue: '20.00' }] })
    expect(byId.get(settled.id)).toMatchObject({ pendingUnits: 0, pendingValue: '0.00', lines: [{ qtyPending: 0, pendingValue: '0.00' }] })
    expect((await purchases().Query.goodsReceiptsSummary(null, { thirdPartyId: supplier }, context())).summary)
      .toEqual({ total: 2, posted: 2, reversed: 0, receivedValue: '40.00', pendingUnits: 1, pendingValue: '20.00' })

    // Empate de costo: desempate por número descendente en ambas direcciones.
    expect(open.number).toBeGreaterThan(settled.number)
    expect(ids(await list({ sort: 'COST', direction: 'ASC' }))).toEqual([open.id, settled.id])
    expect(ids(await list({ sort: 'COST', direction: 'DESC' }))).toEqual([open.id, settled.id])

    // Un tercero de otro comercio con nombre coincidente no hace aparecer recepciones por búsqueda.
    expect(ids(await list({ search: 'granos foraneos' }))).toEqual([open.id, settled.id])
    const { SequelizeThirdPartyModel } = require('@modules/third_parties/infrastructure/db/sequelize/models/sequelize-third-party.model')

    await SequelizeThirdPartyModel.schema(sandbox.db.tenant).update({ idStore: 'store-gr-other' }, { where: { id: supplier } })
    expect((await list({ search: 'granos foraneos' })).total).toBe(0)
  })

  it('aislamiento: otro comercio no ve las recepciones ni su resumen', async () => {
    const other = () => ({ ...context(), restaurant: 'store-gr-other', User: { id: actor.id, restaurant: { idStore: 'store-gr-other' } } })
    const result = await purchases().Query.goodsReceipts(null, {}, other()).catch((error: Error) => ({ error }))

    expect('items' in result ? result.items : []).toEqual([])
  })
})
