/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Auditoría Fase 1: cuentas bancarias (111005 / 138095 / 1110). Qué cuenta usa cada operación y qué no existe.
 * Excel (SKU 000123) -> recepción -> factura a crédito -> venta con descuento y pago mixto -> devolución
 * -> pago al proveedor -> nota crédito. Valores esperados escritos a mano (constantes del enunciado),
 * nunca calculados con el motor. Cantidades en pesos; el libro guarda centavos.
 */
const STORE = 'store-audit-bank-it'
const actor = { id: 'owner-audit-bank', storeId: STORE }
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

describe('Fase 1 — cuentas 111005 / 138095 / 1110', () => {
  const t = () => sandbox.db.tenant
  const q = async (sql: string, replacements: Record<string, unknown> = {}) =>
    (await sandbox.db.connect().query(sql, { replacements, type: 'SELECT' as never })) as Array<Record<string, unknown>>
  const balances = async (to?: string) => {
    const rows = await q(`SELECT a."code" AS code, l."debitMinor" AS d, l."creditMinor" AS c FROM "${t()}.journal_entry_lines" l
      JOIN "${t()}.journal_entries" e ON e."id"=l."entryId" JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId"
      WHERE (:to IS NULL OR e."accountingDate"<=:to)`, { to: to ?? null })
    const out: Record<string, number> = {}

    for (const r of rows) out[String(r.code)] = (out[String(r.code)] ?? 0) + (Number(r.d) - Number(r.c)) / 100
    for (const k of Object.keys(out)) if (out[k] === 0) delete out[k]

    return out
  }
  let supplierId: string, productId: string, transferId: string, sessionId: string, invoice: { id: string }

  beforeAll(async () => {
    await sandbox.setup()
    const { cash, parties, purchases } = lazy()

    supplierId = (await parties.Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Proveedor', isSupplier: true, isCustomer: false, paymentTermDays: 30 },
      profile: { vatResponsible: true, validFrom: '2026-01-01' } }, context)).thirdParty.id
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })
    const methods = await cash.financialMethodReader.findAll(STORE)
    const cashId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId

    transferId = methods.find((x: { financialKind: string }) => x.financialKind === 'BANK_TRANSFER').payId
    at('2026-03-30T08:00:00-05:00')
    sessionId = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 0 }], source: 'TREASURY', reference: 'Cero', idempotencyKey: 'bank-open-0001', selectedPaymentMethodIds: [cashId, transferId] })).id
    productId = String((await sandbox.db.models.Product.schema(t()).create({ pName: 'P', pCode: 'P-1', ProPrice: 23800, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
    at('2026-03-31T09:00:00-05:00')
    const receipt = await purchases.Mutation.receiveGoods(null, { idempotencyKey: 'bank-rec-0001', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: productId, qty: 10, unitCost: '10000' }] } }, context)

    if (!receipt.success) throw new Error(`${receipt.code}: ${receipt.message}`)
    invoice = (await purchases.Mutation.registerSupplierInvoice(null, { idempotencyKey: 'bank-inv-0001', input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: '1', issueDate: '2026-03-31',
      lines: [{ receiptLineId: receipt.receipt.lines[0].id, qty: 10, unitPrice: '10000', taxCode: 'IVA_19', destination: 'TAXED' }] } }, context)).invoice
  })
  afterAll(async () => { jest.useRealTimers(); await sandbox.teardown() })

  it('BANK (1110) no tiene concepto ni mapeo: una línea con ese concepto se rechaza, no cae en otra cuenta', async () => {
    const { ledger, repo } = lazy()

    await expect(repo.transaction(async (tx: unknown) => ledger.postEntry(tx, STORE, {
      sourceType: 'ADJUSTMENT', sourceId: 'probe-bank', accountingDate: '2026-03-31', description: 'probe', createdBy: actor.id,
      lines: [{ concept: 'BANK', debitMinor: 100n, creditMinor: 0n }, { concept: 'SALES_REVENUE', debitMinor: 0n, creditMinor: 100n }]
    }))).rejects.toMatchObject({ code: 'ACCOUNTING_CONCEPT_UNMAPPED' })
    const rows = await q(`SELECT a."code" AS code, m."concept" AS concept FROM "${t()}.accounting_mappings" m JOIN "${t()}.accounting_accounts" a ON a."id"=m."accountId" WHERE a."code" IN ('1110','111005','138095')`)

    expect(rows.map(r => `${r.code}:${r.concept}`).sort()).toEqual(['111005:BANK_ACCOUNT', '138095:COLLECTION_BANK_TRANSFER', '138095:COLLECTION_CARD', '138095:COLLECTION_DIGITAL_WALLET', '138095:COLLECTION_OTHER'])
  })

  it('pago a proveedor por banco sin fondos: se acepta y deja 111005 con saldo acreedor (activo negativo)', async () => {
    at('2026-04-02T10:00:00-05:00')
    const paid = await lazy().purchases.Mutation.paySupplier(null, { idempotencyKey: 'bank-pay-0001', input: { thirdPartyId: supplierId, method: 'BANK', amount: '50000', reference: 'TRF', applications: [{ invoiceId: invoice.id, amount: '50000' }] } }, context)

    expect(paid).toMatchObject({ success: true })
    expect((await balances())['111005']).toBe(-50000)
  })

  it('B-01 visible: libro mayor y balance de comprobación advierten el banco en negativo sin sumarlo a fondos pendientes', async () => {
    const { queries, repo } = lazy()
    const accounts = await repo.transaction((tx: unknown) => queries.listAccounts(tx, STORE)) as Array<{ id: string, code: string }>
    const bankId = accounts.find(a => a.code === '111005')!.id
    const ledger = await repo.transaction((tx: unknown) => queries.generalLedger(tx, STORE, { accountId: bankId, to: '2026-04-30' }))

    expect(ledger.closingBalance).toBe('-50000.00')
    expect(ledger.alerts).toEqual([expect.objectContaining({ code: 'BANK_OVERDRAWN', accountCode: '111005', balance: '-50000.00' })])
    const trial = await repo.transaction((tx: unknown) => queries.trialBalance(tx, STORE, { from: '2026-03-01', to: '2026-04-30' }))

    expect(trial.alerts.map((a: { code: string }) => a.code)).toEqual(['BANK_OVERDRAWN'])
    // Otra cuenta no hereda el aviso.
    const inventory = await repo.transaction((tx: unknown) => queries.generalLedger(tx, STORE, { accountId: accounts.find(a => a.code === '1435')!.id, to: '2026-04-30' }))

    expect(inventory.alerts).toEqual([])
  })

  it('cobro por transferencia entra a 138095 y nunca a banco; el reembolso lo reduce; sin liquidación el saldo no se vacía', async () => {
    at('2026-04-02T11:00:00-05:00')
    const { orders, refunds } = lazy()
    const sale = await orders.Mutation.registerSalesStore(null, { input: [{ pId: productId, shoppingCartRefCode: 'CART-B-1', refCodePid: 'REF-B-1', cantProducts: 4, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: 'B-1', shoppingCartRefCode: 'CART-B-1', payId: transferId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: 95200,
      paymentInput: { methodId: transferId, amountApplied: '95200.00', idempotencyKey: 'bank-sale-pay-0001', confirmed: true, authorizationReference: 'T1' } }, context)

    expect(sale).toMatchObject({ success: true })
    expect((await balances())['138095']).toBe(95200)
    const { queries, repo } = lazy()
    const pendingId = (await repo.transaction((tx: unknown) => queries.listAccounts(tx, STORE)) as Array<{ id: string, code: string }>).find(a => a.code === '138095')!.id
    const pendingLedger = await repo.transaction((tx: unknown) => queries.generalLedger(tx, STORE, { accountId: pendingId, to: '2026-04-30' }))

    // Fondos por liquidar: aviso propio, nunca presentado como saldo bancario disponible.
    expect(pendingLedger.alerts).toEqual([expect.objectContaining({ code: 'PENDING_SETTLEMENT', accountCode: '138095', balance: '95200.00' })])
    const trialWithSale = await repo.transaction((tx: unknown) => queries.trialBalance(tx, STORE, { from: '2026-03-01', to: '2026-04-30' }))

    expect(trialWithSale.alerts.map((a: { code: string, balance: string }) => `${a.code}:${a.balance}`).sort()).toEqual(['BANK_OVERDRAWN:-50000.00', 'PENDING_SETTLEMENT:95200.00'])
    // API GraphQL: mismos avisos, cada cuenta por separado; con accountId solo esa cuenta.
    const { accountingResolvers } = require('../interfaces/graphql/resolvers/accounting.resolver')
    const api = await accountingResolvers.Query.moneyAlerts(null, { to: '2026-04-30' }, context) as Array<{ code: string, accountCode: string, balance: string }>

    expect(api.map(a => `${a.code}:${a.accountCode}:${a.balance}`)).toEqual(['BANK_OVERDRAWN:111005:-50000.00', 'PENDING_SETTLEMENT:138095:95200.00'])
    expect((await accountingResolvers.Query.moneyAlerts(null, { accountId: pendingId }, context)).map((a: { code: string }) => a.code)).toEqual(['PENDING_SETTLEMENT'])
    // Al corte anterior a los movimientos no hay avisos.
    expect(await accountingResolvers.Query.moneyAlerts(null, { to: '2026-03-01' }, context)).toEqual([])
    const preview = await refunds.preview('B-1')
    const done = await refunds.request({ saleReference: 'B-1', scope: 'SELECTED', cashSessionId: sessionId, items: [{ shoppingCartId: preview.lines[0].shoppingCartId, quantity: 4, disposition: 'RESTOCK' }], reason: 'Total', idempotencyKey: 'bank-ref-0001' })

    expect(done.status).toBe('PENDING_EXTERNAL')
    expect((await balances())['138095']).toBe(95200) // pendiente: nada se ha reembolsado en libros
    const supervisor = require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory({ id: 'supervisor-b', storeId: STORE }).refunds

    await supervisor.confirmExternal({ refundId: done.id, externalReference: 'R1', externallyVerified: true, idempotencyKey: 'bank-ref-0001-ok' })
    const b = await balances()

    expect(b['138095']).toBeUndefined() // venta devuelta por completo: el clearing vuelve a cero
    expect(b['1110']).toBeUndefined() // ninguna operación toca 1110
    const touches = await q(`SELECT DISTINCT e."sourceType" AS st, a."code" AS code FROM "${t()}.journal_entry_lines" l JOIN "${t()}.journal_entries" e ON e."id"=l."entryId" JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId" WHERE a."code" IN ('111005','138095','1110') ORDER BY 1,2`)

    expect(touches.map(r => `${r.st}:${r.code}`)).toEqual(['REFUND_PAYMENT:138095', 'SALE_PAYMENT:138095', 'SUPPLIER_PAYMENT:111005'])
    // Ningún asiento DEBITA 111005: no existe el origen de los fondos del banco.
    const debits = await q(`SELECT COUNT(*) AS n FROM "${t()}.journal_entry_lines" l JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId" WHERE a."code"='111005' AND l."debitMinor">0`)

    expect(Number(debits[0].n)).toBe(0)
  })

  it('B-01 contenido: el diagnóstico de solo lectura reporta banco negativo y fondos pendientes por separado, sin escribir', async () => {
    const { runAccountingDiagnostics } = require('../infrastructure/accounting-integrity')
    const count = async () => Number((await q(`SELECT COUNT(*) AS n FROM "${t()}.journal_entries"`))[0].n)
    const before = await count()
    const report = await runAccountingDiagnostics(sandbox.db.connect(), { schema: t(), idStore: STORE })
    const by = Object.fromEntries(report.checks.map((c: { key: string }) => [c.key, c]))

    expect(by.bankNegative).toMatchObject({ status: 'WARN', detail: { code: '111005', balanceMinor: '-5000000', negative: true } })
    // Venta devuelta por completo: el puente queda en cero (no se marca pendiente).
    expect(by.pendingSettlement).toMatchObject({ status: 'OK', detail: { code: '138095', balanceMinor: '0', oldestCollection: null } })
    for (const key of ['documentsWithoutEntry', 'duplicatedEconomicEntries', 'salesWithoutCost', 'revenueMismatch', 'wrongThirdParty', 'wrongPeriod', 'overRefunded', 'kardexMismatch']) {
      expect(by[key]).toMatchObject({ status: 'OK', count: 0 })
    }
    expect(await count()).toBe(before)
  })

  it('pago por banco: traza pago → aplicación → asiento; fallo inducido no deja rastro; la anulación (también concurrente) revierte 111005 una sola vez', async () => {
    const { purchases, ledger, queries, repo } = lazy()
    const bank = async () => (await balances())['111005']
    const entries = async () => Number((await q(`SELECT COUNT(*) AS n FROM "${t()}.journal_entries"`))[0].n)
    const payments = async () => Number((await q(`SELECT COUNT(*) AS n FROM "${t()}.supplier_payments"`))[0].n)

    expect(await bank()).toBe(-50000)
    at('2026-04-03T10:00:00-05:00')
    const input = { thirdPartyId: supplierId, method: 'BANK', amount: '1000', reference: 'TRF-2', applications: [{ invoiceId: invoice.id, amount: '1000' }] }
    // Fallo inducido al contabilizar: ni pago, ni aplicación, ni asiento, ni movimiento de 111005.
    const [entriesBefore, paymentsBefore] = [await entries(), await payments()]
    const spy = jest.spyOn(ledger, 'postEntry').mockRejectedValueOnce(new Error('fallo inducido'))

    // Un error no previsto se propaga (error GraphQL), y la transacción se revierte completa.
    await expect(purchases.Mutation.paySupplier(null, { idempotencyKey: 'bank-pay-fail-0001', input }, context)).rejects.toThrow('fallo inducido')
    spy.mockRestore()
    expect([await entries(), await payments(), await bank()]).toEqual([entriesBefore, paymentsBefore, -50000])

    // El reintento con la misma clave sí registra (no quedó una reserva huérfana de la clave).
    const paid = await purchases.Mutation.paySupplier(null, { idempotencyKey: 'bank-pay-fail-0001', input }, context)

    expect(paid).toMatchObject({ success: true })
    expect(await bank()).toBe(-51000)
    // Trazabilidad: el asiento apunta al pago y la aplicación al asiento.
    const [entry] = await q(`SELECT e."id" AS id, e."sourceType" AS st, e."sourceId" AS sid FROM "${t()}.journal_entries" e WHERE e."sourceId"=:id`, { id: paid.payment.id })

    expect(entry).toMatchObject({ st: 'SUPPLIER_PAYMENT', sid: paid.payment.id })
    const [application] = await q(`SELECT "entrySourceType" AS st, "entrySourceId" AS sid, "amountMinor" AS amount FROM "${t()}.supplier_payment_applications" WHERE "paymentId"=:id`, { id: paid.payment.id })

    expect(application).toMatchObject({ st: 'SUPPLIER_PAYMENT', sid: paid.payment.id })
    expect(String(application.amount)).toBe('100000')
    const alerts = await repo.transaction((tx: unknown) => queries.moneyAlertsAt(tx, STORE, {})) as Array<{ code: string, balance: string }>

    expect(alerts.find(a => a.code === 'BANK_OVERDRAWN')?.balance).toBe('-51000.00')

    // Dos anulaciones simultáneas: una gana, la otra se rechaza; un solo reverso.
    const results = await Promise.all([
      purchases.Mutation.voidSupplierPayment(null, { id: paid.payment.id, reason: 'Pago de prueba' }, context),
      purchases.Mutation.voidSupplierPayment(null, { id: paid.payment.id, reason: 'Pago de prueba' }, context)
    ])

    expect(results.filter((r: { success: boolean }) => r.success)).toHaveLength(1)
    expect(results.find((r: { success: boolean }) => !r.success)).toMatchObject({ code: 'PURCHASE_PAYMENT_VOIDED' })
    const reversals = await q(`SELECT COUNT(*) AS n FROM "${t()}.journal_entries" WHERE "reversalOf"=:id`, { id: entry.id })

    expect(Number(reversals[0].n)).toBe(1)
    expect(await bank()).toBe(-50000)
    // Un reintento posterior tampoco duplica.
    expect(await purchases.Mutation.voidSupplierPayment(null, { id: paid.payment.id, reason: 'Otra vez' }, context)).toMatchObject({ success: false, code: 'PURCHASE_PAYMENT_VOIDED' })
    expect(await bank()).toBe(-50000)
  })
})
