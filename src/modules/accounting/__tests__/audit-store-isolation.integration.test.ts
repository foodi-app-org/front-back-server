/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Auditoría punto 9: aislamiento entre comercios con identificadores de otro comercio en compras, importación, devoluciones, dashboard y diagnóstico.
 * Excel (SKU 000123) -> recepción -> factura a crédito -> venta con descuento y pago mixto -> devolución
 * -> pago al proveedor -> nota crédito. Valores esperados escritos a mano (constantes del enunciado),
 * nunca calculados con el motor. Cantidades en pesos; el libro guarda centavos.
 */
const STORE = 'store-audit-iso-a'
const actor = { id: 'owner-audit-iso-a', storeId: STORE }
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

describe('Aislamiento entre comercios (identificadores cruzados)', () => {
  const OTHER = 'store-audit-iso-b'
  const OTHER_OWNER = 'owner-audit-iso-b'
  const FULL_B = { dashboard: ['read'], finance: ['read', 'approve'], products: ['read', 'create', 'update'], purchases: ['read', 'update', 'approve'], suppliers: ['update'], inventory: ['update', 'approve'], settings: ['update'] }
  const contextB = { restaurant: OTHER, User: { id: OTHER_OWNER, restaurant: { idStore: OTHER } }, pubsub: { publish: jest.fn(async () => undefined) }, access: { idStore: OTHER, isOwner: true, permissions: FULL_B } }
  const tenantOf = (store: string): string => require('@shared/utils/tenant.utils').getTenantName(store)
  const t = () => sandbox.db.tenant
  const q = async (sql: string) => (await sandbox.db.connect().query(sql, { type: 'SELECT' as never })) as Array<Record<string, unknown>>
  const ids: Record<string, string> = {}

  beforeAll(async () => {
    await sandbox.setup()
    await sandbox.db.models.User.schema('public').create({ id: OTHER_OWNER, email: `${OTHER_OWNER}@test.local`, name: OTHER_OWNER })
    await sandbox.db.models.Store.schema('public').create({ idStore: OTHER, id: OTHER_OWNER, storeName: 'Otro comercio', deliveryTimeMinutes: 30, emailStore: 'iso-b@test.local', storePhone: '3000000009' })
    await (await sandbox.db.umzug.createUmzugMigrator(tenantOf(OTHER))).up()
    const { cash, parties, purchases, orders, refunds, imports } = lazy()
    // Comercio A: proveedor, compra, venta por transferencia, devolución pendiente e importación.
    const supplierId = (await parties.Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Proveedor A', isSupplier: true, isCustomer: false, paymentTermDays: 30 }, profile: { vatResponsible: true, validFrom: '2026-01-01' } }, context)).thirdParty.id
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })
    const methods = await cash.financialMethodReader.findAll(STORE)
    const transferId = methods.find((x: { financialKind: string }) => x.financialKind === 'BANK_TRANSFER').payId
    const cashId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId

    at('2026-03-30T08:00:00-05:00')
    const sessionId = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 0 }], source: 'TREASURY', reference: 'Cero', idempotencyKey: 'iso-open-0001', selectedPaymentMethodIds: [cashId, transferId] })).id
    const productId = String((await sandbox.db.models.Product.schema(t()).create({ pName: 'P', pCode: 'P-1', ProPrice: 23800, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))

    at('2026-03-31T09:00:00-05:00')
    const r = await purchases.Mutation.receiveGoods(null, { idempotencyKey: 'iso-rec-0001', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: productId, qty: 10, unitCost: '10000' }] } }, context)

    ids.invoice = (await purchases.Mutation.registerSupplierInvoice(null, { idempotencyKey: 'iso-inv-0001', input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: 'A-1', issueDate: '2026-03-31',
      lines: [{ receiptLineId: r.receipt.lines[0].id, qty: 10, unitPrice: '10000', taxCode: 'IVA_19', destination: 'TAXED' }] } }, context)).invoice.id
    ids.receipt = r.receipt.id
    ids.supplier = supplierId
    expect(await orders.Mutation.registerSalesStore(null, { input: [{ pId: productId, shoppingCartRefCode: 'CART-ISO', refCodePid: 'REF-ISO', cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: 'ISO-1', shoppingCartRefCode: 'CART-ISO', payId: transferId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: 23800,
      paymentInput: { methodId: transferId, amountApplied: '23800.00', idempotencyKey: 'iso-pay-0001', confirmed: true, authorizationReference: 'T' } }, context)).toMatchObject({ success: true })
    const preview = await refunds.preview('ISO-1')

    ids.refund = (await refunds.request({ saleReference: 'ISO-1', scope: 'SELECTED', cashSessionId: sessionId, items: [{ shoppingCartId: preview.lines[0].shoppingCartId, quantity: 1, disposition: 'RESTOCK' }], reason: 'x', idempotencyKey: 'iso-ref-0001' })).id
    ids.job = (await imports.Mutation.createProductImport(null, { idempotencyKey: 'iso-import-0001', fileName: 'a.csv' }, { ...context, access: { idStore: STORE, isOwner: true, permissions: FULL_B } })).job.id
  })
  afterAll(async () => { jest.useRealTimers(); await sandbox.teardown() })

  it('el comercio B no ve ni opera documentos de A por su identificador', async () => {
    const { purchases, imports } = lazy()
    // Control positivo: el comercio dueño sí ve sus documentos con las mismas consultas.
    const own = await purchases.Query.supplierInvoice(null, { id: ids.invoice }, context)

    expect((own.invoice ?? own).id).toBe(ids.invoice)
    expect((await purchases.Query.supplierInvoices(null, {}, context)).items).toHaveLength(1)
    expect((await imports.Query.productImport(null, { id: ids.job }, { ...context, access: { idStore: STORE, isOwner: true, permissions: FULL_B } })).job?.id).toBe(ids.job)
    const invoice = await purchases.Query.supplierInvoice(null, { id: ids.invoice }, contextB)

    expect(invoice.invoice ?? null).toBeNull()
    expect((await purchases.Query.supplierInvoices(null, {}, contextB)).items).toEqual([])
    expect((await purchases.Query.goodsReceipts(null, {}, contextB)).items ?? []).toEqual([])
    expect(await purchases.Mutation.paySupplier(null, { idempotencyKey: 'iso-pay-b-0001', input: { thirdPartyId: ids.supplier, method: 'BANK', amount: '1000', applications: [{ invoiceId: ids.invoice, amount: '1000' }] } }, contextB)).toMatchObject({ success: false })
    expect((await imports.Query.productImport(null, { id: ids.job }, contextB)).job ?? null).toBeNull()
    expect(await imports.Mutation.confirmProductImport(null, { jobId: ids.job }, contextB)).toMatchObject({ success: false })
  })

  it('devoluciones: B no lista, no confirma ni cancela la pendiente de A', async () => {
    const refundsB = require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory({ id: OTHER_OWNER, storeId: OTHER }).refunds

    expect(await refundsB.pending(50)).toEqual([])
    await expect(refundsB.confirmExternal({ refundId: ids.refund, externalReference: 'X', externallyVerified: true, idempotencyKey: 'iso-ok-b-0001' })).rejects.toMatchObject({ code: 'REFUND_NOT_FOUND' })
    await expect(refundsB.cancel({ refundId: ids.refund, reason: 'x', idempotencyKey: 'iso-cancel-b-0001' })).rejects.toMatchObject({ code: 'REFUND_NOT_FOUND' })
    expect((await lazy().refunds.pending(50)).map((item: { id: string }) => item.id)).toEqual([ids.refund])
  })

  it('dashboard y diagnóstico de B no incluyen cifras de A; las tablas de A no reciben filas de B', async () => {
    const resolver = require('../../dashboard_commercial/interfaces/graphql/resolvers/dashboard-commercial.resolver')
    const resolvers = resolver.dashboardCommercialResolvers ?? Object.values(resolver)[0]
    const trend = await resolvers.Query.getDashboardSalesTrend(null, { filter: { preset: 'custom', from: '2026-03-01', to: '2026-04-30', timezone: 'America/Bogota' }, metrics: ['gross_sales', 'purchases_gross'] }, contextB)

    expect(trend.totalGrossRevenue).toBe(0)
    const ownTrend = await resolvers.Query.getDashboardSalesTrend(null, { filter: { preset: 'custom', from: '2026-03-01', to: '2026-04-30', timezone: 'America/Bogota' }, metrics: ['gross_sales'] }, { ...context, access: { idStore: STORE, isOwner: true, permissions: FULL_B } })

    expect(ownTrend.totalGrossRevenue).toBe(23800)
    expect(Object.fromEntries(trend.metrics.map((m: { id: string, value: number }) => [m.id, m.value]))).toEqual({ gross_sales: 0, purchases_gross: 0 })
    const report = await require('../infrastructure/accounting-integrity').runAccountingDiagnostics(sandbox.db.connect(), { schema: tenantOf(OTHER), idStore: OTHER })

    expect(report.checks.filter((c: { status: string }) => c.status === 'WARN')).toEqual([])
    // Avisos de dinero (B-01): los de A no aparecen en B, ni pidiendo una cuenta de A por su identificador.
    const accounting = require('../interfaces/graphql/resolvers/accounting.resolver').accountingResolvers
    const ownAlerts = await accounting.Query.moneyAlerts(null, {}, context) as Array<{ accountId: string }>

    expect(ownAlerts.length).toBeGreaterThan(0)
    expect(await accounting.Query.moneyAlerts(null, {}, contextB)).toEqual([])
    for (const alert of ownAlerts) expect(await accounting.Query.moneyAlerts(null, { accountId: alert.accountId }, contextB)).toEqual([])
    const foreign = await q(`SELECT COUNT(*) AS n FROM "${t()}.journal_entries" WHERE "idStore" <> '${STORE}'`)

    expect(Number(foreign[0].n)).toBe(0)
  })
})
