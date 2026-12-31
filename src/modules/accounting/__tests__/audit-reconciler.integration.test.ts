/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import { auditReconcile,EMPTY_AUDIT } from './support/audit-reconciler'
import {
 EMPTY_REPORT, type Query,reconcile
} from './support/rt02-reconciler'

/**
 * Auditoría Fase 8: el conciliador debe encontrar defectos sembrados. Se compara rt02-reconciler con el complementario (audit-reconciler) y con reconcileSaleCost para resúmenes.
 * Excel (SKU 000123) -> recepción -> factura a crédito -> venta con descuento y pago mixto -> devolución
 * -> pago al proveedor -> nota crédito. Valores esperados escritos a mano (constantes del enunciado),
 * nunca calculados con el motor. Cantidades en pesos; el libro guarda centavos.
 */
const STORE = 'store-audit-rec-it'
const actor = { id: 'owner-audit-rec', storeId: STORE }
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

// SQL plano en esta prueba: es la única forma de SEMBRAR corrupción controlada en datos desechables (ningún caso de uso la produce).
describe('Fase 8 — el conciliador encuentra defectos sembrados', () => {
  const t = () => sandbox.db.tenant
  const T = (n: string) => `"${t()}.${n}"`
  const q: Query = async (sql, replacements = {}) => (await sandbox.db.connect().query(sql, { replacements, type: 'SELECT' as never })) as Array<Record<string, unknown>>
  const exec = async (sql: string, replacements: Record<string, unknown> = {}) => {
    try { await sandbox.db.connect().query(sql, { replacements }) } catch (error) { throw new Error(`SQL: ${(error as { original?: Error }).original?.message ?? String(error)} :: ${sql.slice(0, 60)}`) }
  }
  const both = async () => ({ rt02: await reconcile(q, t(), STORE), audit: await auditReconcile(q, t(), STORE) })
  /** Diagnóstico de PRODUCCIÓN (solo lectura, ejecutable con `npm run accounting:diagnostics`): claves en WARN. */
  const production = async () => {
    const { runAccountingDiagnostics } = require('../infrastructure/accounting-integrity')
    const report = await runAccountingDiagnostics(sandbox.db.connect(), { schema: t(), idStore: STORE })

    return (report.checks as Array<{ key: string, status: string }>).filter(c => c.status === 'WARN').map(c => c.key)
  }
  const nonEmpty = (r: Record<string, string[]>) => Object.fromEntries(Object.entries(r).filter(([, v]) => v.length > 0))
  const matrix: Record<string, { rt02: string[], audit: string[], production?: string[] }> = {}
  // El diario está protegido por disparadores JOURNAL_IMMUTABLE: para SEMBRAR corrupción (como la haría una escritura externa)
  // se retiran y se restauran exactamente con su SQL original.
  const unguarded = async (fn: () => Promise<void>) => {
    const guards = await q('SELECT "name","sql" FROM sqlite_master WHERE "type"=\'trigger\' AND "sql" LIKE \'%JOURNAL_IMMUTABLE%\'')

    expect(guards.length).toBeGreaterThan(0)
    for (const g of guards) await exec(`DROP TRIGGER "${String(g.name)}"`)
    try { await fn() } finally { for (const g of guards) await exec(String(g.sql)) }
  }
  const seed = async (name: string, inject: () => Promise<void>, undo: () => Promise<void>) => {
    await unguarded(inject)
    const r = await both()

    matrix[name] = { rt02: Object.keys(nonEmpty(r.rt02 as unknown as Record<string, string[]>)), audit: Object.keys(nonEmpty(r.audit as unknown as Record<string, string[]>)), production: (await production()).filter(key => key !== 'bankNegative' && key !== 'pendingSettlement') }
    // El diagnóstico de producción detecta exactamente lo mismo que el conciliador de pruebas (misma lógica, otra vía).
    expect(matrix[name].production).toEqual(matrix[name].audit)
    await unguarded(undo)
    expect(await both()).toEqual({ rt02: EMPTY_REPORT, audit: EMPTY_AUDIT })

    return matrix[name]
  }
  const entryOf = async (sourceType: string) => (await q(`SELECT "id","number","sourceId","accountingDate","requestHash","description","createdBy","createdAt","postedAt","status","currency" FROM ${T('journal_entries')} WHERE "sourceType"=:st LIMIT 1`, { st: sourceType }))[0]
  const accountId = async (code: string) => String((await q(`SELECT "id" FROM ${T('accounting_accounts')} WHERE "code"=:code`, { code }))[0].id)
  let productId: string, saleId: string

  beforeAll(async () => {
    await sandbox.setup()
    const { cash, parties, purchases, orders, refunds } = lazy()
    const supplierId = (await parties.Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Proveedor', isSupplier: true, isCustomer: false, paymentTermDays: 30 }, profile: { vatResponsible: true, validFrom: '2026-01-01' } }, context)).thirdParty.id
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })
    const methods = await cash.financialMethodReader.findAll(STORE)
    const cashId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    const transferId = methods.find((x: { financialKind: string }) => x.financialKind === 'BANK_TRANSFER').payId

    at('2026-03-30T08:00:00-05:00')
    const sessionId = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 0 }], source: 'TREASURY', reference: 'Cero', idempotencyKey: 'recon-open-0001', selectedPaymentMethodIds: [cashId, transferId] })).id

    productId = String((await sandbox.db.models.Product.schema(t()).create({ pName: 'P', pCode: 'P-1', ProPrice: 23800, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
    at('2026-03-31T09:00:00-05:00')
    const r = await purchases.Mutation.receiveGoods(null, { idempotencyKey: 'recon-rec-0001', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: productId, qty: 10, unitCost: '10000' }] } }, context)
    const inv = (await purchases.Mutation.registerSupplierInvoice(null, { idempotencyKey: 'recon-inv-0001', input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: '1', issueDate: '2026-03-31',
      lines: [{ receiptLineId: r.receipt.lines[0].id, qty: 10, unitPrice: '10000', taxCode: 'IVA_19', destination: 'TAXED' }] } }, context)).invoice

    at('2026-03-31T23:59:00-05:00')
    expect(await orders.Mutation.registerSalesStore(null, { input: [{ pId: productId, shoppingCartRefCode: 'CART-1', refCodePid: 'REF-1', cantProducts: 4, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: 'S-1', shoppingCartRefCode: 'CART-1', payId: transferId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: 85680, discount: { type: 'PERCENT', value: 10 },
      paymentInput: { methodId: transferId, amountApplied: '85680.00', idempotencyKey: 'recon-pay-0001', confirmed: true, authorizationReference: 'T1' } }, context)).toMatchObject({ success: true })
    at('2026-04-01T00:01:00-05:00')
    const preview = await refunds.preview('S-1')

    saleId = preview.saleId
    const req = await refunds.request({ saleReference: 'S-1', scope: 'SELECTED', cashSessionId: sessionId, items: [{ shoppingCartId: preview.lines[0].shoppingCartId, quantity: 1, disposition: 'RESTOCK' }], reason: 'x', idempotencyKey: 'recon-ref-0001' })

    await require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory({ id: 'supervisor-rec', storeId: STORE }).refunds.confirmExternal({ refundId: req.id, externalReference: 'R', externallyVerified: true, idempotencyKey: 'recon-ok-0001' })
    at('2026-04-02T10:00:00-05:00')
    expect(await purchases.Mutation.paySupplier(null, { idempotencyKey: 'recon-supp-0001', input: { thirdPartyId: supplierId, method: 'BANK', amount: '50000', reference: 'P', applications: [{ invoiceId: inv.id, amount: '50000' }] } }, context)).toMatchObject({ success: true })
    at('2026-04-03T10:00:00-05:00')
    expect(await purchases.Mutation.registerSupplierCreditNote(null, { idempotencyKey: 'recon-nc-0001', input: { invoiceId: inv.id, docNumber: 'NC-1', issueDate: '2026-04-03', reason: 'x', lines: [{ invoiceLineId: inv.lines[0].id, qty: 2 }] } }, context)).toMatchObject({ success: true })
  })
  afterAll(async () => {
    console.log('AUDIT-F8-MATRIX', JSON.stringify(matrix, null, 1)) // eslint-disable-line no-console
    jest.useRealTimers(); await sandbox.teardown()
  })

  it('datos limpios: ambos conciliadores vacíos (sin falsos positivos); producción solo informa los saldos de dinero', async () => {
    expect(await both()).toEqual({ rt02: EMPTY_REPORT, audit: EMPTY_AUDIT })
    // 111005 queda en −50.000 (pago por banco sin ingreso registrable) y 138095 en 64.260 (sin liquidación): B-01.
    expect((await production()).sort()).toEqual(['bankNegative', 'pendingSettlement'])
  })

  it('1. asiento duplicado pero equilibrado (copia del costo de venta con otro origen)', async () => {
    const e = await entryOf('SALE_COST')
    const id = '00000000-0000-4000-8000-00000000dup1'
    const m = await seed('duplicado', async () => {
      await exec(`INSERT INTO ${T('journal_entries')} ("id","idStore","number","sourceType","sourceId","requestHash","accountingDate","description","currency","status","createdBy","createdAt","postedAt")
        SELECT :id,"idStore",(SELECT MAX("number")+1 FROM ${T('journal_entries')}),"sourceType",'dup-source',"requestHash","accountingDate","description","currency","status","createdBy","createdAt","postedAt" FROM ${T('journal_entries')} WHERE "id"=:src`, { id, src: e.id })
      await exec(`INSERT INTO ${T('journal_entry_lines')} ("id","idStore","entryId","lineNo","accountId","debitMinor","creditMinor","memo","saleId","thirdPartyId")
        SELECT "id" || '-dup',"idStore",:id,"lineNo","accountId","debitMinor","creditMinor","memo","saleId","thirdPartyId" FROM ${T('journal_entry_lines')} WHERE "entryId"=:src`, { id, src: e.id })
    }, async () => {
      await exec(`DELETE FROM ${T('journal_entry_lines')} WHERE "entryId"=:id`, { id })
      await exec(`DELETE FROM ${T('journal_entries')} WHERE "id"=:id`, { id })
    })

    expect(m.audit).toEqual(expect.arrayContaining(['duplicatedEconomicEntries']))
  })

  it.each(['REFUND_PAYMENT', 'REFUND_COST', 'PURCHASE_RECEIPT', 'SUPPLIER_INVOICE', 'SUPPLIER_PAYMENT', 'SUPPLIER_CREDIT_NOTE'])('1b. %s duplicado sin documento propio que lo respalde', async (sourceType) => {
    const e = await entryOf(sourceType)
    const id = `dup-${sourceType}`
    const m = await seed(`duplicado ${sourceType}`, async () => {
      await exec(`INSERT INTO ${T('journal_entries')} ("id","idStore","number","sourceType","sourceId","requestHash","accountingDate","description","currency","status","createdBy","createdAt","postedAt")
        SELECT :id,"idStore",(SELECT MAX("number")+1 FROM ${T('journal_entries')}),"sourceType",'dup-refund',"requestHash","accountingDate","description","currency","status","createdBy","createdAt","postedAt" FROM ${T('journal_entries')} WHERE "id"=:src`, { id, src: e.id })
      await exec(`INSERT INTO ${T('journal_entry_lines')} ("id","idStore","entryId","lineNo","accountId","debitMinor","creditMinor","memo","saleId","thirdPartyId")
        SELECT "id" || '-dup',"idStore",:id,"lineNo","accountId","debitMinor","creditMinor","memo","saleId","thirdPartyId" FROM ${T('journal_entry_lines')} WHERE "entryId"=:src`, { id, src: e.id })
    }, async () => {
      await exec(`DELETE FROM ${T('journal_entry_lines')} WHERE "entryId"=:id`, { id })
      await exec(`DELETE FROM ${T('journal_entries')} WHERE "id"=:id`, { id })
    })

    expect(m.audit).toEqual(expect.arrayContaining(['duplicatedEconomicEntries']))
  })

  it('2. asiento omitido (pago a proveedor sin su asiento)', async () => {
    const e = await entryOf('SUPPLIER_PAYMENT')
    const m = await seed('omitido', async () => exec(`UPDATE ${T('journal_entries')} SET "sourceId"='perdido' WHERE "id"=:id`, { id: e.id }),
      async () => exec(`UPDATE ${T('journal_entries')} SET "sourceId"=:s WHERE "id"=:id`, { id: e.id, s: e.sourceId }))

    expect(m.audit).toContain('documentsWithoutEntry')
  })

  it('3. cuenta equivocada (ingreso de la venta llevado a Otros ingresos 4295)', async () => {
    const revenue = await accountId('4135')
    const other = await accountId('4295')
    const line = (await q(`SELECT l."id" FROM ${T('journal_entry_lines')} l JOIN ${T('journal_entries')} e ON e."id"=l."entryId" WHERE e."sourceType"='SALE_PAYMENT' AND l."accountId"=:a`, { a: revenue }))[0].id
    const m = await seed('cuenta', async () => exec(`UPDATE ${T('journal_entry_lines')} SET "accountId"=:o WHERE "id"=:id`, { o: other, id: line }),
      async () => exec(`UPDATE ${T('journal_entry_lines')} SET "accountId"=:a WHERE "id"=:id`, { a: revenue, id: line }))

    expect(m.audit).toContain('revenueMismatch')
  })

  it('4. tercero incorrecto en la cuenta por pagar de la factura', async () => {
    const ap = await accountId('2205')
    const line = (await q(`SELECT l."id", l."thirdPartyId" FROM ${T('journal_entry_lines')} l JOIN ${T('journal_entries')} e ON e."id"=l."entryId" WHERE e."sourceType"='SUPPLIER_INVOICE' AND l."accountId"=:a`, { a: ap }))[0]
    const m = await seed('tercero', async () => exec(`UPDATE ${T('journal_entry_lines')} SET "thirdPartyId"='otro-tercero' WHERE "id"=:id`, { id: line.id }),
      async () => exec(`UPDATE ${T('journal_entry_lines')} SET "thirdPartyId"=:tp WHERE "id"=:id`, { tp: line.thirdPartyId, id: line.id }))

    expect(m.audit).toContain('wrongThirdParty')
  })

  it('5. periodo equivocado (factura de marzo asentada en abril; cobro de marzo asentado en abril)', async () => {
    const inv = await entryOf('SUPPLIER_INVOICE')
    const pay = await entryOf('SALE_PAYMENT')
    const m = await seed('periodo', async () => {
      await exec(`UPDATE ${T('journal_entries')} SET "accountingDate"='2026-04-01' WHERE "id" IN (:ids)`, { ids: [inv.id, pay.id] })
    }, async () => {
      await exec(`UPDATE ${T('journal_entries')} SET "accountingDate"='2026-03-31' WHERE "id" IN (:ids)`, { ids: [inv.id, pay.id] })
    })

    expect(m.audit).toContain('wrongPeriod')
  })

  it('6. venta sin costo (su asiento de costo desaparece)', async () => {
    const e = await entryOf('SALE_COST')
    const m = await seed('sinCosto', async () => exec(`UPDATE ${T('journal_entries')} SET "sourceType"='ADJUSTMENT' WHERE "id"=:id`, { id: e.id }),
      async () => exec(`UPDATE ${T('journal_entries')} SET "sourceType"='SALE_COST' WHERE "id"=:id`, { id: e.id }))

    expect(m.audit).toContain('salesWithoutCost')
  })

  it('6b. producto de inventario vendido sin costo conocido ni asiento; y costo congelado distinto del asentado', async () => {
    const e = await entryOf('SALE_COST')
    const [part] = await q('SELECT "name" FROM sqlite_master WHERE "type"=\'table\' AND "name" LIKE :like AND "name" NOT LIKE \'%_all\'', { like: `${t()}.sale_cost_line_p_%` })
    const costLine = `"${String(part.name)}"`
    const [sold] = await q(`SELECT "costNo","costMinor" FROM ${costLine} WHERE "kind"='SALE'`)
    const setCost = async (cost: unknown) => exec(`UPDATE ${costLine} SET "costMinor"=:cost WHERE "costNo"=:no`, { cost, no: sold.costNo })
    const unknown = await seed('sinCostoConocido', async () => {
      await setCost(null)
      await exec(`UPDATE ${T('journal_entries')} SET "sourceType"='ADJUSTMENT' WHERE "id"=:id`, { id: e.id })
    }, async () => {
      await setCost(sold.costMinor)
      await exec(`UPDATE ${T('journal_entries')} SET "sourceType"='SALE_COST' WHERE "id"=:id`, { id: e.id })
    })

    expect(unknown.audit).toEqual(['salesWithoutCost'])
    const mismatch = await seed('costoDistinto', async () => setCost(Number(sold.costMinor) + 1), async () => setCost(sold.costMinor))

    expect(mismatch.audit).toEqual(['costAmountMismatch'])
  })

  it('7. devolución duplicada (la misma devolución completada dos veces; el esquema impide compartir el pago)', async () => {
    const id = '00000000-0000-4000-8000-00000000ref2'
    const m = await seed('devolucionDuplicada', async () => {
      await exec(`INSERT INTO ${T('sale_refunds')} ("id","idStore","saleId","originalPaymentId","saleReference","status","scope","amountMinor","reason","requestedBy","requestedAt","idempotencyKey","requestHash","confirmedBy","confirmedAt","paymentId","externalReference")
        SELECT :id,"idStore","saleId","originalPaymentId","saleReference","status","scope","amountMinor","reason","requestedBy","requestedAt",'dup-key',"requestHash","confirmedBy","confirmedAt",NULL,"externalReference" || '-dup' FROM ${T('sale_refunds')} WHERE "saleId"=:sale`, { id, sale: saleId })
    }, async () => exec(`DELETE FROM ${T('sale_refunds')} WHERE "id"=:id`, { id }))

    expect(m.audit).toContain('overRefunded')
  })

  it('8. kardex distinto de existencias', async () => {
    const m = await seed('kardex', async () => exec(`UPDATE ${T('product_models')} SET "stock"="stock"+1 WHERE "pId"=:p`, { p: productId }),
      async () => exec(`UPDATE ${T('product_models')} SET "stock"="stock"-1 WHERE "pId"=:p`, { p: productId }))

    expect(m.audit).toContain('kardexMismatch')
  })

  it('9. resumen de costo desactualizado: lo detecta reconcileSaleCost (no los conciliadores de diario)', async () => {
    const rollup = require('../../inventory_valuation/infrastructure/persistence/sale-cost-rollup')
    const port = require('@shared/infrastructure/persistence/partitioning').sequelizeSqlPort(STORE, null, sandbox.db.connect())

    await rollup.syncSaleCostRollup(sandbox.db.connect(), STORE)
    const range = { fromMs: Date.parse('2026-03-01T05:00:00Z'), toMs: Date.parse('2026-05-01T05:00:00Z') }

    expect(await rollup.reconcileSaleCost(port, range)).toEqual([])
    const stored = await q(`SELECT "slot","kind" FROM ${T('sale_cost_rollup_slot')} LIMIT 1`)

    expect(stored.length).toBe(1)
    const m = await seed('resumen', async () => exec(`UPDATE ${T('sale_cost_rollup_slot')} SET "costMinor"="costMinor"+100 WHERE "slot"=:s AND "kind"=:k`, { s: stored[0].slot, k: stored[0].kind }),
      async () => exec(`UPDATE ${T('sale_cost_rollup_slot')} SET "costMinor"="costMinor"-100 WHERE "slot"=:s AND "kind"=:k`, { s: stored[0].slot, k: stored[0].kind }))

    await exec(`UPDATE ${T('sale_cost_rollup_slot')} SET "costMinor"="costMinor"+100 WHERE "slot"=:s AND "kind"=:k`, { s: stored[0].slot, k: stored[0].kind })
    expect((await rollup.reconcileSaleCost(port, range)).length).toBeGreaterThan(0)
    await exec(`UPDATE ${T('sale_cost_rollup_slot')} SET "costMinor"="costMinor"-100 WHERE "slot"=:s AND "kind"=:k`, { s: stored[0].slot, k: stored[0].kind })
    expect(m).toEqual({ rt02: [], audit: [], production: [] })
  })
})
