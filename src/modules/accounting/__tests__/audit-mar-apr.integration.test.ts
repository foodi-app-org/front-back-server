/** @jest-environment node */
import { EMPTY_REPORT, reconcile, type Query } from './support/rt02-reconciler'
import { EMPTY_AUDIT, auditReconcile } from './support/audit-reconciler'
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Auditoría contable: caso marzo/abril de punta a punta por el camino real.
 * Excel (SKU 000123) -> recepción -> factura a crédito -> venta con descuento y pago mixto -> devolución
 * -> pago al proveedor -> nota crédito. Valores esperados escritos a mano (constantes del enunciado),
 * nunca calculados con el motor. Cantidades en pesos; el libro guarda centavos.
 */
const STORE = 'store-audit-ma-it'
const actor = { id: 'owner-audit-ma', storeId: STORE }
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

const FULL = { dashboard: ['read'], finance: ['read', 'approve'], products: ['read', 'create', 'update'], categories: ['create', 'update'], purchases: ['read', 'update', 'approve'], suppliers: ['update'], inventory: ['update', 'approve'], settings: ['update'] }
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

type Q = Array<Record<string, unknown>>
describe('Auditoría marzo/abril — compra a crédito, venta, devolución, pago y nota crédito', () => {
  const t = () => sandbox.db.tenant
  const q = async (sql: string, replacements: Record<string, unknown> = {}) =>
    (await sandbox.db.connect().query(sql, { replacements, type: 'SELECT' as never })) as Q
  const big = (v: unknown) => BigInt(String(v ?? '0'))
  /** Saldo (débito − crédito) por código de cuenta, en centavos, hasta una fecha contable inclusive. */
  const balances = async (opts: { from?: string, to?: string } = {}) => {
    const rows = await q(`SELECT a."code" AS code, l."debitMinor" AS d, l."creditMinor" AS c FROM "${t()}.journal_entry_lines" l
      JOIN "${t()}.journal_entries" e ON e."id"=l."entryId" JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId"
      WHERE e."idStore"=:store AND (:from IS NULL OR e."accountingDate">=:from) AND (:to IS NULL OR e."accountingDate"<=:to)`,
    { store: STORE, from: opts.from ?? null, to: opts.to ?? null })
    const out: Record<string, bigint> = {}
    for (const r of rows) out[String(r.code)] = (out[String(r.code)] ?? 0n) + big(r.d) - big(r.c)
    for (const k of Object.keys(out)) if (out[k] === 0n) delete out[k]
    return out
  }
  const entries = async () => q(`SELECT "number","sourceType","accountingDate" FROM "${t()}.journal_entries" ORDER BY "number"`)
  const pesos = (b: Record<string, bigint>) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Number(v) / 100]))
  const observed: Record<string, unknown> = {}
  let supplierId: string
  let productId: string
  let cashMethodId: string
  let transferMethodId: string
  let sessionId: string

  beforeAll(async () => {
    await sandbox.setup()
    const { cash, parties } = lazy()
    supplierId = (await parties.Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Distribuidora Andina', isSupplier: true, isCustomer: false, paymentTermDays: 30 },
      profile: { vatResponsible: true, validFrom: '2026-01-01' }
    }, context)).thirdParty.id
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Caja principal', defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })
    const methods = await cash.financialMethodReader.findAll(STORE)
    observed.methodKinds = methods.map((m: { financialKind: string, name?: string }) => `${m.financialKind}:${m.name ?? ''}`)
    cashMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    transferMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'BANK_TRANSFER').payId
    sessionId = (await cash.operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 0 }], source: 'TREASURY', reference: 'Apertura en cero', idempotencyKey: 'open-ma-1',
      selectedPaymentMethodIds: [cashMethodId, transferMethodId]
    })).id
    // B-01: la aplicación no tiene vía para registrar el saldo inicial de banco ni capital (decisión pendiente del contador).
    // Antes esta prueba asentaba una apertura de 100.000 contra INVENTORY_OPENING (360510), lo que mezclaba patrimonio de
    // inventario con dinero. Ahora no se siembra apertura: se concilian VARIACIONES desde cero, cuenta por cuenta.
  })
  afterAll(async () => {
    jest.useRealTimers()
    // eslint-disable-next-line no-console
    console.log('AUDIT-OBSERVED', JSON.stringify(observed, (_k, v) => typeof v === 'bigint' ? Number(v) / 100 : v, 1))
    await sandbox.teardown()
  })

  it('1. Excel 30-mar: SKU 000123 con proveedor y sin saldo no mueve stock, deuda ni asientos', async () => {
    at('2026-03-30T10:00:00-05:00')
    const { imports, runner } = lazy()
    const before = await entries()
    const { job } = await imports.Mutation.createProductImport(null, { idempotencyKey: 'ma-import-0001', fileName: 'plantilla.csv' }, context)
    expect(await imports.Mutation.appendProductImportRows(null, { jobId: job.id, rows: [
      { rowNumber: 2, name: 'Producto 000123', sku: '000123', salePrice: '23800', supplier: 'Distribuidora Andina' }
    ] }, context)).toMatchObject({ success: true })
    expect(await imports.Mutation.validateProductImport(null, { jobId: job.id }, context)).toMatchObject({ success: true })
    const rows = (await imports.Query.productImportRows(null, { jobId: job.id, limit: 50 }, context)).items
    observed.importRow = rows.map((r: Record<string, unknown>) => ({ state: r.state, action: r.action, stockMode: r.stockMode, issues: r.issues }))
    expect(await imports.Mutation.confirmProductImport(null, { jobId: job.id }, context)).toMatchObject({ success: true })
    const done = await runner.createProductImportProcessor(STORE, {}).run(job.id)
    observed.importResult = done
    const product = await sandbox.db.models.Product.schema(t()).findOne({ attributes: ['pId', 'pName', 'pCode', 'stock', 'manageStock', 'ProPrice', 'taxCode', 'priceIncludesTax'], where: { pName: 'Producto 000123' }, raw: true }) as Record<string, unknown> | null
    observed.product = product
    productId = String(product?.pId)
    expect(done).toMatchObject({ status: 'COMPLETED', failedRows: 0 })
    expect(Number(product?.stock)).toBe(0)
    expect(await entries()).toEqual(before)
    observed.supplierLinks = await q(`SELECT * FROM "${t()}.supplier_products"`).catch(() => 'sin tabla/forma distinta')
    observed.layers = await q(`SELECT "unitId","qtyOnHand","valueMinor" FROM "${t()}.inventory_cost_layers"`)
  })

  it('2. Recepción 31-mar 10 u a 10.000 + factura a crédito IVA 19 %: inventario 100.000, IVA 19.000, deuda 119.000', async () => {
    const { purchases } = lazy()
    at('2026-03-31T09:00:00-05:00')
    const receipt = await purchases.Mutation.receiveGoods(null, { idempotencyKey: 'ma-rec-0001', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: productId, qty: 10, unitCost: '10000' }] } }, context)
    expect(receipt).toMatchObject({ success: true })
    observed.afterReceipt = pesos(await balances())
    observed.stockAfterReceipt = (await sandbox.db.models.Product.schema(t()).findOne({ attributes: ['stock'], where: { pId: productId }, raw: true }) as Record<string, unknown>).stock
    at('2026-03-31T09:30:00-05:00')
    const bill = await purchases.Mutation.registerSupplierInvoice(null, { idempotencyKey: 'ma-inv-0001', input: {
      thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber: '1001', issueDate: '2026-03-31', dueDate: '2026-04-30',
      lines: [{ receiptLineId: receipt.receipt.lines[0].id, qty: 10, unitPrice: '10000', taxCode: 'IVA_19', destination: 'TAXED' }]
    } }, context)
    expect(bill).toMatchObject({ success: true })
    observed.invoice = bill.invoice
    invoiceRef = { id: bill.invoice.id, lineId: bill.invoice.lines[0].id }
    const b = pesos(await balances())
    observed.afterInvoice = b
    expect(b['1435']).toBe(100000)
    expect(b['240810']).toBe(19000)
    expect(b['2205']).toBe(-119000)
  })
  let invoiceRef: { id: string, lineId: string }

  it('3. Venta 31-mar 23:59: 4 u a 23.800 IVA incl., desc. 10 %, cobro 85.680 por transferencia (variante: pago mixto deshabilitado)', async () => {
    at('2026-03-31T23:59:00-05:00')
    const { orders } = lazy()
    const sale = await orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: 'CART-MA-1', refCodePid: 'REF-MA-1', cantProducts: 4, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: 'MA-1', shoppingCartRefCode: 'CART-MA-1', payId: transferMethodId, cashSessionId: sessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: 85680, discount: { type: 'PERCENT', value: 10 },
      // SPLIT_PAYMENTS.enabled=false (política vigente): el cobro mixto 30.000+55.680 no es ejecutable. Variante soportada: un solo medio.
      paymentInput: { methodId: transferMethodId, amountApplied: '85680.00', idempotencyKey: 'pay-ma-1-transfer', confirmed: true, authorizationReference: 'TRF-MA-1' }
    }, context)
    observed.saleResponse = { success: sale.success, message: sale.message, errors: sale.errors }
    expect(sale).toMatchObject({ success: true })
    observed.saleHeader = (await q(`SELECT "pCodeRef","totalProductsPrice","discountAmount","netTotal","stPId" FROM "${t()}.sale_index" WHERE "pCodeRef"='MA-1'`).catch(() => null))
    const b = pesos(await balances({ to: '2026-03-31' }))
    observed.afterSale = b
    // Oráculo manual: ingreso 72.000, IVA 13.680, costo 40.000, cobro 85.680 en «fondos pendientes de liquidación».
    expect(b).toEqual({ '1435': 60000, '2205': -119000, '2408': -13680, '4135': -72000, '6135': 40000, '138095': 85680, '240810': 19000 })
  })

  it('4. Cierre de marzo (saldos al 31-mar)', async () => {
    observed.marchClose = pesos(await balances({ to: '2026-03-31' }))
    observed.marchFlows = pesos(await balances({ from: '2026-03-01', to: '2026-03-31' }))
    const m = observed.marchClose as Record<string, number>
    expect(-(m['4135'] ?? 0)).toBe(72000) // ingreso neto sin IVA de marzo
    expect(-(m['2408'] ?? 0)).toBe(13680) // IVA de ventas
    expect(m['6135']).toBe(40000) // costo de venta
    expect(m['1435']).toBe(60000) // valor del inventario al corte (6 u)
    expect(-(m['2205'] ?? 0)).toBe(119000) // deuda al proveedor al corte
    expect(m['240810']).toBe(19000) // IVA de compras
    expect(Number((await sandbox.db.models.Product.schema(t()).findOne({ attributes: ['stock'], where: { pId: productId }, raw: true }) as Record<string, unknown>).stock)).toBe(6)
  })

  it('5. Devolución 1-abr 00:01 de 1 u reingresable', async () => {
    at('2026-04-01T00:01:00-05:00')
    const { refunds } = lazy()
    const preview = await refunds.preview('MA-1')
    observed.refundPreview = preview
    const line = preview.lines[0]
    const done = await refunds.request({ saleReference: 'MA-1', scope: 'SELECTED', cashSessionId: sessionId,
      items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }], reason: 'Devolución caso', idempotencyKey: 'ref-ma-1' })
    observed.refund = done
    observed.afterRequestFlows = pesos(await balances({ from: '2026-04-01' }))
    observed.stockAfterRequest = (await sandbox.db.models.Product.schema(t()).findOne({ attributes: ['stock'], where: { pId: productId }, raw: true }) as Record<string, unknown>).stock
    const supervisor = require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory({ id: 'supervisor-ma', storeId: STORE }).refunds
    const confirmed = await supervisor.confirmExternal({ refundId: done.id, externalReference: 'REV-TRF-MA-1', externallyVerified: true, idempotencyKey: 'ref-ma-1-confirm' })
    observed.refundConfirmed = { status: confirmed.status, paymentId: confirmed.paymentId }
    observed.afterRefundFlows = pesos(await balances({ from: '2026-04-01' }))
    observed.stockAfterConfirm = (await sandbox.db.models.Product.schema(t()).findOne({ attributes: ['stock'], where: { pId: productId }, raw: true }) as Record<string, unknown>).stock
    // Devolución 1-abr: -18.000 ingreso (cuenta 4175), -3.420 IVA, -10.000 costo, +1 u, reembolso 21.420 por el medio original.
    expect(observed.afterRefundFlows).toEqual({ '1435': 10000, '2408': 3420, '4175': 18000, '6135': -10000, '138095': -21420 })
    expect(observed.stockAfterConfirm).toBe(7)
    observed.refundPayments = await q(`SELECT "id","direction","methodId","amountAppliedMinor","settlementAmountMinor" FROM "${t()}.sale_payments" ORDER BY "createdAt"`).catch(() => null)
  })

  it('6. Pago 2-abr 50.000 por banco y nota crédito 3-abr (2 u, 23.800)', async () => {
    const { purchases } = lazy()
    at('2026-04-02T10:00:00-05:00')
    const paid = await purchases.Mutation.paySupplier(null, { idempotencyKey: 'ma-pay-0001', input: {
      thirdPartyId: supplierId, method: 'BANK', amount: '50000', reference: 'TRF-PROV-1', applications: [{ invoiceId: invoiceRef.id, amount: '50000' }]
    } }, context)
    observed.payment = { success: paid.success, message: paid.message, code: paid.code }
    at('2026-04-03T10:00:00-05:00')
    const note = await purchases.Mutation.registerSupplierCreditNote(null, { idempotencyKey: 'ma-nc-0001', input: {
      invoiceId: invoiceRef.id, docNumber: 'NC-1', issueDate: '2026-04-03', reason: 'Devolución al proveedor', lines: [{ invoiceLineId: invoiceRef.lineId, qty: 2 }]
    } }, context)
    observed.creditNote = { success: note.success, message: note.message, code: note.code, note: note.creditNote }
    observed.aprilFlows = pesos(await balances({ from: '2026-04-01', to: '2026-04-03' }))
    observed.cumulative = pesos(await balances({ to: '2026-04-03' }))
    observed.stockFinal = (await sandbox.db.models.Product.schema(t()).findOne({ attributes: ['stock'], where: { pId: productId }, raw: true }) as Record<string, unknown>).stock
    observed.layersFinal = await q(`SELECT "unitId","qtyOnHand","valueMinor" FROM "${t()}.inventory_cost_layers"`)
    // Acumulado al 3-abr (ingreso neto = 4135 + 4175): 54.000; IVA ventas 10.260; costo 30.000; IVA compras 15.200; inventario 50.000 (5 u); deuda 45.200.
    expect(observed.cumulative).toEqual({ '1435': 50000, '2205': -45200, '2408': -10260, '4135': -72000, '4175': 18000, '6135': 30000, '111005': -50000, '138095': 64260, '240810': 15200 })
    expect(observed.aprilFlows).toEqual({ '1435': -10000, '2205': 73800, '2408': 3420, '4175': 18000, '6135': -10000, '111005': -50000, '138095': -21420, '240810': -3800 })
    expect(observed.stockFinal).toBe(5)
    expect(paid).toMatchObject({ success: true })
    expect(note).toMatchObject({ success: true, creditNote: { base: '20000.00', tax: '3800.00', total: '23800.00' } })
    // B-01, cada cuenta por separado (variación desde cero; con un saldo sintético previo de 100.000, 111005 sería 50.000):
    //   caja 1105 = 0 (variante de un solo medio: SPLIT_PAYMENTS apagado);
    //   111005 «Bancos - pagos a proveedores» = −50.000 (solo recibe salidas: no existe ingreso ni apertura de banco);
    //   138095 «Fondos pendientes de liquidación» = 85.680 − 21.420 = 64.260 (no es dinero disponible: no hay liquidación).
    // Su suma NO es un saldo bancario; solo se usa para conciliar que ningún movimiento de dinero se perdió.
    const cumulative = observed.cumulative as Record<string, number>
    expect(cumulative['1105'] ?? 0).toBe(0)
    expect(cumulative['111005']).toBe(-50000)
    expect(cumulative['138095']).toBe(64260)
    expect(cumulative['111005'] + cumulative['138095']).toBe(85680 - 21420 - 50000)
    observed.reconcile = await reconcile(q as Query, t(), STORE)
    expect(observed.reconcile).toEqual(EMPTY_REPORT)
    expect(await auditReconcile(q as Query, t(), STORE)).toEqual(EMPTY_AUDIT)
    observed.journal = await entries()
    observed.trial = await lazy().repo.transaction(async (tx: unknown) => lazy().queries.trialBalance(tx, STORE))
  })

  it('7. Dashboard (getDashboardSalesTrend) contra el libro: marzo, abril y acumulado', async () => {
    const resolver = require('../../dashboard_commercial/interfaces/graphql/resolvers/dashboard-commercial.resolver')
    const resolvers = resolver.dashboardCommercialResolvers ?? resolver.default ?? Object.values(resolver)[0]
    const ids = ['gross_sales', 'net_sales', 'revenue_ex_tax', 'discounts', 'refunds', 'orders', 'units_sold', 'average_ticket', 'tax_collected', 'cogs', 'cost_recovered_by_refunds',
      'net_cogs', 'gross_profit', 'gross_margin', 'markup', 'avg_profit_per_sale', 'purchases_gross', 'supplier_credit_notes', 'purchases_net', 'purchase_tax', 'purchase_vat_deductible', 'goods_received', 'supplier_payments']
    const trend = async (from: string, to: string) => {
      const r = await resolvers.Query.getDashboardSalesTrend(null, { filter: { preset: 'custom', from, to, timezone: 'America/Bogota' }, metrics: ids }, context)
      return { metrics: Object.fromEntries((r.metrics as Array<{ id: string, value: number | null }>).map(m => [m.id, m.value])), totals: { revenue: r.totalRevenue, gross: r.totalGrossRevenue, refunds: r.totalRefunds, taxes: r.totalTaxes, discounts: r.totalDiscounts, orders: r.totalOrders, ticket: r.averageTicket, currentNetTicket: r.currentNetAverageTicket, pending: r.pendingRefunds }, notes: r.notes }
    }
    const march = await trend('2026-03-01', '2026-03-31')
    const april = await trend('2026-04-01', '2026-04-03')
    const all = await trend('2026-03-01', '2026-04-03')
    observed.dashboard = { march, april, all }
    // Oráculo manual (pesos). Acumulado: ingreso 54.000, costo 30.000, utilidad 24.000, margen 24/54 = 44,44 %, markup 24/30 = 80 %.
    expect(all.metrics).toMatchObject({ revenue_ex_tax: 54000, net_cogs: 30000, gross_profit: 24000, markup: 80, tax_collected: 10260, refunds: 21420, cogs: 40000, cost_recovered_by_refunds: 10000 })
    expect(all.metrics.gross_margin).toBeCloseTo(44.44, 2)
    expect(march.metrics).toMatchObject({ revenue_ex_tax: 72000, net_cogs: 40000, gross_profit: 32000, tax_collected: 13680, discounts: 9520, orders: 1, units_sold: 4 })
    expect(april.metrics).toMatchObject({ revenue_ex_tax: -18000, net_cogs: -10000, gross_profit: -8000, tax_collected: -3420, refunds: 21420 })
    // D-02: marzo conserva su ticket AL CORTE (85.680) aunque la devolución llegue en abril; la devolución cuenta en abril
    // (fecha de movimiento). El neto actualizado a hoy de las ventas de marzo (64.260) va en un campo con su propia definición.
    expect(march.totals).toMatchObject({ ticket: 85680, currentNetTicket: 64260, orders: 1, refunds: 0 })
    expect(march.metrics.average_ticket).toBe(85680)
    // Abril: cero ventas y una devolución: sin denominador, el ticket no es determinable (0 en el contrato Float!), la métrica es null.
    expect(april.totals).toMatchObject({ ticket: 0, orders: 0, refunds: 21420 })
    expect(april.metrics.average_ticket).toBeNull()
    const summary = async (from: string, to: string) => (await resolvers.Query.getDashboardSummary(null, { filter: { preset: 'custom', from, to, timezone: 'America/Bogota' } }, context))
    const marchSummary = await summary('2026-03-01', '2026-03-31')
    observed.marchSummary = { averageTicket: marchSummary.averageTicket, currentNetAverageTicket: marchSummary.currentNetAverageTicket }
    expect(marchSummary.averageTicket).toMatchObject({ value: 85680 })
    expect(marchSummary.currentNetAverageTicket).toMatchObject({ value: 64260 })
    // Margen acumulado ≠ promedio de márgenes mensuales (44,44 % vs 44,44 % y 44,44 %: coinciden aquí por proporcionalidad; se verifica con importes).
    expect(all.metrics.gross_profit).toBe((march.metrics.gross_profit as number) + (april.metrics.gross_profit as number))
  })

  it('8. Estado de resultados (GraphQL profitAndLoss y exportación financial.profit) del 1-mar al 3-abr = libro', async () => {
    const reports = require('../../reports/interfaces/graphql/resolvers/reports.resolver').reportsResolvers
    const pl = await reports.Query.profitAndLoss(null, { from: '2026-03-01', to: '2026-04-03' }, context)
    observed.profitAndLoss = pl
    // Libro: 4135 −72.000, 4175 +18.000 → ingreso neto 54.000; 6135 30.000 → bruto 24.000. Sin gastos.
    expect(pl).toMatchObject({ operatingRevenue: '72000.00', salesReturns: '18000.00', netRevenue: '54000.00', costOfSales: '30000.00' })
    const ReportDataService = require('../../reports/infrastructure/data/report-data.service').ReportDataService
    const xp = await new ReportDataService(t()).build('financial.profit', '2026-03-01', '2026-04-03', 'America/Bogota')
    observed.profitExport = { rows: xp.rows, summary: xp.summary }
    const row = (label: RegExp) => xp.rows.find((r: { line: string }) => label.test(r.line))?.amount
    expect(row(/^Ingresos operacionales/)).toBe(72000)
    expect(row(/^Devoluciones/)).toBe(-18000)
    expect(row(/^Costo de ventas/)).toBe(-30000)
    // Exportación de impuestos con una nota crédito de proveedor en el periodo (reproducido desde la interfaz: fallaba
    // con «deductible: expected non-negative canonical decimal» y tumbaba toda la exportación).
    const taxes = await new ReportDataService(t()).build('financial.taxes', '2026-03-01', '2026-04-03', 'America/Bogota')
    expect(taxes.summary.find((item: { label: string }) => /IVA descontable de compras/.test(item.label))?.value).toBe(15200)
    // Margen por producto = libro: ingreso neto sin IVA y con descuento (72.000 − 18.000), costo 30.000 → 24.000.
    // Antes tomaba precio con IVA sin descuento (95.200 − 23.800 = 71.400 → margen 41.400).
    const margin = await new ReportDataService(t()).build('financial.productMargin', '2026-03-01', '2026-04-03', 'America/Bogota')
    expect(margin.summary.find((item: { label: string }) => item.label === 'Ingreso neto')?.value).toBe(54000)
    expect(margin.summary.find((item: { label: string }) => /^Margen bruto/.test(item.label))?.value).toBe(24000)
    // Abril solo trae la nota crédito: el neto es negativo (−3.800) y debe exportarse, no fallar.
    const april = await new ReportDataService(t()).build('financial.taxes', '2026-04-01', '2026-04-03', 'America/Bogota')
    expect(april.summary.find((item: { label: string }) => /IVA descontable de compras/.test(item.label))?.value).toBe(-3800)
  })
})
