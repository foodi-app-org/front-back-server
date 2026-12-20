/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Auditoría Fase 5: lo que se congela en la venta frente a cambios posteriores de perfil, impuesto, precio y costo.
 * Excel (SKU 000123) -> recepción -> factura a crédito -> venta con descuento y pago mixto -> devolución
 * -> pago al proveedor -> nota crédito. Valores esperados escritos a mano (constantes del enunciado),
 * nunca calculados con el motor. Cantidades en pesos; el libro guarda centavos.
 */
const STORE = 'store-audit-tax-it'
const actor = { id: 'owner-audit-tax', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)
const profile: Record<string, unknown> = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, vatResponsible: true, defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: false }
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




describe('Fase 5 — congelamiento histórico', () => {
  const t = () => sandbox.db.tenant
  const q = async (sql: string, replacements: Record<string, unknown> = {}) =>
    (await sandbox.db.connect().query(sql, { replacements, type: 'SELECT' as never })) as Array<Record<string, unknown>>
  const balances = async (from?: string, to?: string) => {
    const rows = await q(`SELECT a."code" AS code, l."debitMinor" AS d, l."creditMinor" AS c FROM "${t()}.journal_entry_lines" l
      JOIN "${t()}.journal_entries" e ON e."id"=l."entryId" JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId"
      WHERE (:from IS NULL OR e."accountingDate">=:from) AND (:to IS NULL OR e."accountingDate"<=:to)`, { from: from ?? null, to: to ?? null })
    const out: Record<string, number> = {}
    for (const r of rows) out[String(r.code)] = (out[String(r.code)] ?? 0) + (Number(r.d) - Number(r.c)) / 100
    for (const k of Object.keys(out)) if (out[k] === 0) delete out[k]
    return out
  }
  const taxReport = (from: string, to: string) => require('../../taxes/infrastructure/tax-report.query').loadTaxReport(STORE, new Date(`${from}T00:00:00-05:00`), new Date(`${to}T23:59:59-05:00`))
  const iva = (r: { totals: { byFamily: Array<{ family: string, netTax: number }> } }) => r.totals.byFamily.find(x => x.family === 'IVA')?.netTax ?? 0
  let productId: string, transferId: string, sessionId: string, supplierId: string
  const snapshot = async () => ({
    march: await balances('2026-03-01', '2026-03-31'),
    sale: (await q(`SELECT "netTotal" FROM ${(await (require('../../status_order/infrastructure/persistence/sale-history.views') as typeof import('../../status_order/infrastructure/persistence/sale-history.views')).saleViewsForTenant(t())).orders} WHERE "pCodeRef"='T-1'`))[0],
    taxes: (await lazy().refunds.preview('T-1')).remainingTaxes,
    ivaMarch: iva(await taxReport('2026-03-01', '2026-03-31'))
  })
  let frozen: Awaited<ReturnType<typeof snapshot>>

  beforeAll(async () => {
    await sandbox.setup()
    const { cash, parties, imports, runner, purchases } = lazy()
    supplierId = (await parties.Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Proveedor', isSupplier: true, isCustomer: false, paymentTermDays: 30 },
      profile: { vatResponsible: true, validFrom: '2026-01-01' } }, context)).thirdParty.id
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })
    const methods = await cash.financialMethodReader.findAll(STORE)
    const cashId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    transferId = methods.find((x: { financialKind: string }) => x.financialKind === 'BANK_TRANSFER').payId
    at('2026-03-30T08:00:00-05:00')
    sessionId = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 0 }], source: 'TREASURY', reference: 'Cero', idempotencyKey: 'taxfrz-open-0001', selectedPaymentMethodIds: [cashId, transferId] })).id
    const { job } = await imports.Mutation.createProductImport(null, { idempotencyKey: 'taxfrz-import-0001', fileName: 'p.csv' }, context)
    await imports.Mutation.appendProductImportRows(null, { jobId: job.id, rows: [{ rowNumber: 2, name: 'Producto T', sku: '000777', salePrice: '23800', supplier: 'Proveedor' }] }, context)
    await imports.Mutation.validateProductImport(null, { jobId: job.id }, context)
    await imports.Mutation.confirmProductImport(null, { jobId: job.id }, context)
    await runner.createProductImportProcessor(STORE, {}).run(job.id)
    productId = String((await sandbox.db.models.Product.schema(t()).findOne({ attributes: ['pId'], where: { pName: 'Producto T' }, raw: true }) as Record<string, unknown>).pId)
    at('2026-03-31T09:00:00-05:00')
    const r = await purchases.Mutation.receiveGoods(null, { idempotencyKey: 'taxfrz-rec-0001', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: productId, qty: 10, unitCost: '10000' }] } }, context)
    await purchases.Mutation.registerSupplierInvoice(null, { idempotencyKey: 'taxfrz-inv-0001', input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: '1', issueDate: '2026-03-31',
      lines: [{ receiptLineId: r.receipt.lines[0].id, qty: 10, unitPrice: '10000', taxCode: 'IVA_19', destination: 'TAXED' }] } }, context)
  })
  afterAll(async () => { jest.useRealTimers(); await sandbox.teardown() })

  it('venta de marzo con el producto importado (taxCode null -> perfil IVA_19): 4 × 23.800 con 10 % de descuento', async () => {
    at('2026-03-31T20:00:00-05:00')
    const sale = await lazy().orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: 'CART-T-1', refCodePid: 'REF-T-1', cantProducts: 4, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: 'T-1', shoppingCartRefCode: 'CART-T-1', payId: transferId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: 85680, discount: { type: 'PERCENT', value: 10 },
      paymentInput: { methodId: transferId, amountApplied: '85680.00', idempotencyKey: 'taxfrz-pay-0001', confirmed: true, authorizationReference: 'T1' } }, context)
    expect(sale).toMatchObject({ success: true })
    frozen = await snapshot()
    expect(frozen.march).toMatchObject({ '4135': -72000, '2408': -13680, '6135': 40000 })
    expect(frozen.ivaMarch).toBe(13680)
    expect(frozen.taxes).toEqual([{ taxCode: 'IVA_19', rate: '19', baseMinor: '7200000', taxMinor: '1368000' }])
  })

  it('cambia perfil (IVA_5 por defecto, precios sin IVA), impuesto del producto (IVA_5), precio y costo: la venta y marzo no cambian', async () => {
    at('2026-04-02T09:00:00-05:00')
    Object.assign(profile, { defaultTaxCode: 'IVA_5', pricesIncludeTax: false })
    await sandbox.db.models.Product.schema(t()).update({ taxCode: 'IVA_5', priceIncludesTax: false, ProPrice: 50000, pName: 'Producto T renombrado' }, { where: { pId: productId } })
    const { purchases } = lazy()
    const r = await purchases.Mutation.receiveGoods(null, { idempotencyKey: 'taxfrz-rec-0002', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: productId, qty: 6, unitCost: '30000' }] } }, context)
    expect(r).toMatchObject({ success: true })
    expect(await snapshot()).toEqual(frozen)
  })

  it('devolución de 1 u de la venta original en abril: usa IVA 19 %, descuento y costo 10.000 originales', async () => {
    at('2026-04-03T09:00:00-05:00')
    const preview = await lazy().refunds.preview('T-1')
    const req = await lazy().refunds.request({ saleReference: 'T-1', scope: 'SELECTED', cashSessionId: sessionId, items: [{ shoppingCartId: preview.lines[0].shoppingCartId, quantity: 1, disposition: 'RESTOCK' }], reason: 'x', idempotencyKey: 'taxfrz-ref-0001' })
    expect(req).toMatchObject({ amountMinor: '2142000', items: [{ taxCode: 'IVA_19', taxBaseMinor: '1800000', taxAmountMinor: '342000' }] })
    const sup = require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory({ id: 'supervisor-tax', storeId: STORE }).refunds
    await sup.confirmExternal({ refundId: req.id, externalReference: 'R', externallyVerified: true, idempotencyKey: 'taxfrz-ok-0001' })
    const april = await balances('2026-04-03', '2026-04-03')
    expect(april).toEqual({ '1435': 10000, '2408': 3420, '4175': 18000, '6135': -10000, '138095': -21420 })
    expect((await snapshot()).march).toEqual(frozen.march)
  })
})
