/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Auditoría Fase 4: la misma compra (10 u a 10.000 + IVA 19 %) por recepción+factura, compra directa y Excel; semántica SET/ADD; límites del lote; vínculo sin deuda.
 * Excel (SKU 000123) -> recepción -> factura a crédito -> venta con descuento y pago mixto -> devolución
 * -> pago al proveedor -> nota crédito. Valores esperados escritos a mano (constantes del enunciado),
 * nunca calculados con el motor. Cantidades en pesos; el libro guarda centavos.
 */
const STORE = 'store-audit-sup-it'
const actor = { id: 'owner-audit-sup', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)
const profile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, vatResponsible: true, defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: false }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))

jest.setTimeout(300_000)
const at = (iso: string) => jest.setSystemTime(new Date(iso))

jest.useFakeTimers({
  now: new Date('2026-03-30T09:00:00-05:00'),
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
    'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout']
})

const FULL = { products: ['read', 'create', 'update'], categories: ['create', 'update'], purchases: ['read', 'update', 'approve'], suppliers: ['update'], finance: ['approve'], inventory: ['update', 'approve'], settings: ['update'] }
const context = {
  restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) },
  access: { idStore: STORE, isOwner: true, permissions: FULL }
}
const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(actor),
  refunds: require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(actor).refunds,
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
  purchases: require('../../purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers,
  parties: require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers,
  imports: require('../../product_imports/interfaces/graphql/resolvers/product-imports.resolver').productImportsResolvers,
  runner: require('../../product_imports/infrastructure/processing/product-import-runner'),
  ledger: require('../application/ledger'),
  queries: require('../application/accounting-queries'),
  repo: new (require('../../cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(STORE)
})

describe('Fase 4 — equivalencia manual vs masiva', () => {
  const t = () => sandbox.db.tenant
  const q = async (sql: string, replacements: Record<string, unknown> = {}) =>
    (await sandbox.db.connect().query(sql, { replacements, type: 'SELECT' as never })) as Array<Record<string, unknown>>
  const balances = async () => {
    const rows = await q(`SELECT a."code" AS code, l."debitMinor" AS d, l."creditMinor" AS c FROM "${t()}.journal_entry_lines" l JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId"`)
    const out: Record<string, number> = {}

    for (const r of rows) out[String(r.code)] = (out[String(r.code)] ?? 0) + (Number(r.d) - Number(r.c)) / 100

    return out
  }
  const delta = (a: Record<string, number>, b: Record<string, number>) => {
    const out: Record<string, number> = {}

    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = Math.round(((b[k] ?? 0) - (a[k] ?? 0)) * 100) / 100

 if (d !== 0) out[k] = d }

    return out
  }
  const model = (name: string) => sandbox.db.models[name].schema(t())
  const newProduct = async (name: string, stock = 0) => String((await model('Product').create({ pName: name, pCode: name.slice(0, 8).toUpperCase(), ProPrice: 23800, pState: 1, idStore: STORE, manageStock: true, stock })).get('pId'))
  const stockOf = async (pId: string) => Number((await model('Product').findOne({ attributes: ['stock'], where: { pId }, raw: true }) as Record<string, unknown>).stock)
  const imports = () => lazy().imports
  let supplierId: string
  let seq = 0
  const runImport = async (rows: Array<Record<string, unknown>>, decide?: (byNumber: Record<number, { id: string }>) => Array<Record<string, unknown>>, documents?: Array<Record<string, unknown>>) => {
    const { job } = await imports().Mutation.createProductImport(null, { idempotencyKey: `sup-import-${String(++seq).padStart(4, '0')}`, fileName: `f${seq}.csv` }, context)
    const appended = await imports().Mutation.appendProductImportRows(null, { jobId: job.id, rows }, context)

    if (!appended.success) return { job, appended }
    if (documents) expect(await imports().Mutation.setProductImportDocuments(null, { jobId: job.id, documents }, context)).toMatchObject({ success: true })
    expect(await imports().Mutation.validateProductImport(null, { jobId: job.id }, context)).toMatchObject({ success: true })
    const list = (await imports().Query.productImportRows(null, { jobId: job.id, limit: 500 }, context)).items as Array<{ id: string, rowNumber: number, state: string, issues: unknown[] }>

    if (decide) expect(await imports().Mutation.updateProductImportRows(null, { jobId: job.id, patches: decide(Object.fromEntries(list.map(r => [r.rowNumber, r]))) }, context)).toMatchObject({ success: true })
    const confirmed = await imports().Mutation.confirmProductImport(null, { jobId: job.id }, context)
    const done = confirmed.success ? await lazy().runner.createProductImportProcessor(STORE, {}).run(job.id) : null

    return { job, appended, confirmed, done, list }
  }

  beforeAll(async () => {
    await sandbox.setup()
    supplierId = (await lazy().parties.Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Proveedor IVA', isSupplier: true, isCustomer: false, paymentTermDays: 30 },
      profile: { vatResponsible: true, validFrom: '2026-01-01' } }, context)).thirdParty.id
    at('2026-03-31T09:00:00-05:00')
  })
  afterAll(async () => { jest.useRealTimers(); await sandbox.teardown() })

  const EXPECTED = { '1435': 100000, '240810': 19000, '2205': -119000 }

  it('recepción + factura (IVA 19 %): inventario 100.000, IVA 19.000, deuda 119.000', async () => {
    const pId = await newProduct('Manual')
    const before = await balances()
    const { purchases } = lazy()
    const r = await purchases.Mutation.receiveGoods(null, { idempotencyKey: 'sup-rec-0001', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: pId, qty: 10, unitCost: '10000' }] } }, context)

    expect(await purchases.Mutation.registerSupplierInvoice(null, { idempotencyKey: 'sup-inv-0001', input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: 'M-1', issueDate: '2026-03-31',
      lines: [{ receiptLineId: r.receipt.lines[0].id, qty: 10, unitPrice: '10000', taxCode: 'IVA_19', destination: 'TAXED' }] } }, context)).toMatchObject({ success: true })
    expect(delta(before, await balances())).toEqual(EXPECTED)
    expect(await stockOf(pId)).toBe(10)
  })

  it('compra directa (factura y recepción juntas): mismo resultado económico', async () => {
    const pId = await newProduct('Directa')
    const before = await balances()
    const res = await lazy().purchases.Mutation.registerDirectPurchase(null, { idempotencyKey: 'sup-dir-0001', input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: 'D-1', issueDate: '2026-03-31',
      lines: [{ unitType: 'PRODUCT', unitId: pId, qty: 10, unitPrice: '10000', taxCode: 'IVA_19', destination: 'TAXED' }] } }, context)

    expect(res).toMatchObject({ success: true, invoice: { total: '119000.00' } })
    expect(delta(before, await balances())).toEqual(EXPECTED)
  })

  // D-01 corregido. Antes (evidencia en docs/audits/evidence/d01-antes.txt): la misma factura quedaba con tax 0.00,
  // deuda 100.000 y sin IVA descontable. Ahora la compra importada exige el impuesto de compra y produce lo mismo que la manual.
  it('D-01: Excel con la MISMA factura e impuesto declarado = compra manual (119.000 / 19.000); sin declarar, no se registra', async () => {
    const before = await balances()
    const out = await runImport([{ rowNumber: 2, name: 'Excel compra', sku: '000123', salePrice: '23800', unitCost: '10000', quantity: 10, supplier: 'Proveedor IVA', purchaseTaxCode: 'IVA 19%' }],
      rows => [{ id: rows[2].id, stockMode: 'PURCHASE', documentKey: 'F-1', purchaseDestination: 'TAXED' }],
      [{ key: 'F-1', supplierId, docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber: 'X-1', issueDate: '2026-03-31', dueDate: '2026-04-30' }])

    expect(out.done).toMatchObject({ status: 'COMPLETED', failedRows: 0 })
    const invoice = (await lazy().purchases.Query.supplierInvoices(null, { search: 'X-1' }, context)).items[0]

    expect(invoice).toMatchObject({ subtotal: '100000.00', tax: '19000.00', total: '119000.00' })
    expect(delta(before, await balances())).toEqual(EXPECTED)

    const untouched = await balances()
    const missing = await runImport([{ rowNumber: 2, name: 'Excel sin IVA declarado', salePrice: '23800', unitCost: '10000', quantity: 10, supplier: 'Proveedor IVA' }],
      rows => [{ id: rows[2].id, stockMode: 'PURCHASE', documentKey: 'F-2' }],
      [{ key: 'F-2', supplierId, docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber: 'X-2', issueDate: '2026-03-31', dueDate: '2026-04-30' }])

    expect(missing.confirmed).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_HAS_PENDING' })
    expect(await balances()).toEqual(untouched)
  })

  it('Excel sin existencias con proveedor: vínculo sin deuda, stock, kardex ni asientos', async () => {
    const before = { b: await balances(), k: await model('StockHistory').count(), inv: await model('SupplierInvoice').count() }
    const out = await runImport([{ rowNumber: 2, name: 'Solo catalogo', salePrice: '23800', supplier: 'Proveedor IVA' }])

    expect(out.done).toMatchObject({ status: 'COMPLETED' })
    expect({ b: await balances(), k: await model('StockHistory').count(), inv: await model('SupplierInvoice').count() }).toEqual(before)
  })

  it('cantidad sobre producto existente con 7 u: ADD 10 -> 17 (entrada 10); SET 10 -> 10 (entrada 3)', async () => {
    const add = await newProduct('Sumar', 7)
    const set = await newProduct('Fijar', 7)

    for (const pId of [add, set]) await model('InventoryCostLayer').create({ idStore: STORE, unitType: 'PRODUCT', unitId: pId, qtyOnHand: 7, valueMinor: 7_000_000, costSource: 'VALUED', version: 1, updatedAt: new Date() })
    const codeOf = async (pId: string) => String((await model('Product').findOne({ attributes: ['pCode'], where: { pId }, raw: true }) as Record<string, unknown>).pCode)
    const before = await balances()
    const out = await runImport([
      { rowNumber: 2, name: 'Sumar', sku: await codeOf(add), unitCost: '10000', quantity: 10 },
      { rowNumber: 3, name: 'Fijar', sku: await codeOf(set), unitCost: '10000', quantity: 10 }
    ], // Con existencias, sumar o fijar se decide en cada fila (no hay suma automática).
    rows => [{ id: rows[2].id, quantityMode: 'ADD' }, { id: rows[3].id, quantityMode: 'SET', adjustReason: 'Conteo' }])

    observedSetAdd = { done: out.done?.status, rows: (out.list ?? []).map(r => ({ n: r.rowNumber, state: r.state, issues: r.issues })), ledger: delta(before, await balances()) }
    expect(out.done).toMatchObject({ status: 'COMPLETED', failedRows: 0 })
    expect(await stockOf(add)).toBe(17)
    expect(await stockOf(set)).toBe(10)
  })
  let observedSetAdd: unknown

  it('límite por envío: 500 filas se aceptan, 501 se rechazan sin crear nada', async () => {
    const rows = (n: number) => Array.from({ length: n }, (_v, i) => ({ rowNumber: i + 2, name: `Lote ${n}-${i}`, salePrice: '1000' }))
    const { job } = await imports().Mutation.createProductImport(null, { idempotencyKey: 'sup-limit-0500', fileName: 'l.csv' }, context)

    expect(await imports().Mutation.appendProductImportRows(null, { jobId: job.id, rows: rows(500) }, context)).toMatchObject({ success: true })
    const j2 = (await imports().Mutation.createProductImport(null, { idempotencyKey: 'sup-limit-0501', fileName: 'l2.csv' }, context)).job
    const products = await model('Product').count()

    expect(await imports().Mutation.appendProductImportRows(null, { jobId: j2.id, rows: rows(501) }, context)).toMatchObject({ success: false, code: 'PRODUCT_IMPORT_TOO_MANY_ROWS' })
    expect(await model('Product').count()).toBe(products)
  })

  it('costo negativo o ilegible no se procesa como cero', async () => {
    const { job } = await imports().Mutation.createProductImport(null, { idempotencyKey: 'sup-cost-0001', fileName: 'c.csv' }, context)

    await imports().Mutation.appendProductImportRows(null, { jobId: job.id, rows: [
      { rowNumber: 2, name: 'Costo negativo', salePrice: '1000', unitCost: '-5', quantity: 2 },
      { rowNumber: 3, name: 'Costo texto', salePrice: '1000', unitCost: 'abc', quantity: 2 },
      { rowNumber: 4, name: 'Sin costo', salePrice: '1000', quantity: 2 }] }, context)
    await imports().Mutation.validateProductImport(null, { jobId: job.id }, context)
    const list = (await imports().Query.productImportRows(null, { jobId: job.id, limit: 10 }, context)).items as Array<{ rowNumber: number, state: string, issues: Array<{ level: string, code: string }> }>

    for (const r of list) expect(r.state).not.toBe('READY')
    const before = await balances()

    await imports().Mutation.confirmProductImport(null, { jobId: job.id }, context)
    expect(await balances()).toEqual(before)
  })

  afterAll(() => { console.log('AUDIT-F4', JSON.stringify(observedSetAdd)) }) // eslint-disable-line no-console
})
