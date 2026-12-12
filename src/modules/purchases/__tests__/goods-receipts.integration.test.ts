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

  it('validaciones: sin costo en recepción directa y producto sin control de inventario no mueven stock', async () => {
    expect(await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0020', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: rice, qty: 1 }] } }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_LINE_COST_REQUIRED' })
    await sandbox.db.models.Product.schema(sandbox.db.tenant).update({ manageStock: false }, { where: { pId: rice } })
    expect(await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'gr-key-0021', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: rice, qty: 1, unitCost: '1' }] } }, context()))
      .toMatchObject({ success: false, code: 'INVENTORY_UNIT_NOT_MANAGED' })
    await sandbox.db.models.Product.schema(sandbox.db.tenant).update({ manageStock: true }, { where: { pId: rice } })
    expect(await stockOf(rice)).toBe(4)
  })
})
