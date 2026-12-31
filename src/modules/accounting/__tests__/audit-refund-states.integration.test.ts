/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Auditoría Fase 2: máquina de estados de devoluciones (PENDING_EXTERNAL / COMPLETED / CANCELLED) y pagos mixtos deshabilitados.
 * Excel (SKU 000123) -> recepción -> factura a crédito -> venta con descuento y pago mixto -> devolución
 * -> pago al proveedor -> nota crédito. Valores esperados escritos a mano (constantes del enunciado),
 * nunca calculados con el motor. Cantidades en pesos; el libro guarda centavos.
 */
const STORE = 'store-audit-ref-it'
const actor = { id: 'owner-audit-ref', storeId: STORE }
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

describe('Fase 2 — devoluciones: estados, fechas, atomicidad e idempotencia', () => {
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
  const count = async (table: string) => Number((await q(`SELECT COUNT(*) AS n FROM "${t()}.${table}"`))[0].n)
  const stockOf = async () => Number((await sandbox.db.models.Product.schema(t()).findOne({ attributes: ['stock'], where: { pId: productId }, raw: true }) as Record<string, unknown>).stock)
  const supervisor = () => require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory({ id: 'supervisor-ref', storeId: STORE }).refunds
  let productId: string, transferId: string, cashId: string, sessionId: string
  let seq = 0
  const sell = async (ref: string, qty: number, extra: Record<string, unknown> = {}) => lazy().orders.Mutation.registerSalesStore(null, { input: [{ pId: productId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: qty, comments: '', dataExtra: [], dataOptional: [] }],
    pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: transferId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: 23800 * qty,
    paymentInput: { methodId: transferId, amountApplied: (23800 * qty).toFixed(2), idempotencyKey: `refsale-pay-${ref}`, confirmed: true, authorizationReference: `T-${ref}` }, ...extra }, context)
  const request = async (ref: string, qty: number) => {
    const preview = await lazy().refunds.preview(ref)

    return lazy().refunds.request({ saleReference: ref, scope: 'SELECTED', cashSessionId: sessionId, items: [{ shoppingCartId: preview.lines[0].shoppingCartId, quantity: qty, disposition: 'RESTOCK' }], reason: 'Caso', idempotencyKey: `refreq-${ref}-${++seq}` })
  }

  beforeAll(async () => {
    await sandbox.setup()
    const { cash, parties, purchases } = lazy()
    const supplierId = (await parties.Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Proveedor', isSupplier: true, isCustomer: false, paymentTermDays: 30 },
      profile: { vatResponsible: true, validFrom: '2026-01-01' } }, context)).thirdParty.id
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })
    const methods = await cash.financialMethodReader.findAll(STORE)

    cashId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    transferId = methods.find((x: { financialKind: string }) => x.financialKind === 'BANK_TRANSFER').payId
    at('2026-03-30T08:00:00-05:00')
    sessionId = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 0 }], source: 'TREASURY', reference: 'Cero', idempotencyKey: 'refstate-open-0001', selectedPaymentMethodIds: [cashId, transferId] })).id
    productId = String((await sandbox.db.models.Product.schema(t()).create({ pName: 'P', pCode: 'P-1', ProPrice: 23800, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
    at('2026-03-31T09:00:00-05:00')
    const receipt = await purchases.Mutation.receiveGoods(null, { idempotencyKey: 'refstate-rec-0001', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: productId, qty: 30, unitCost: '10000' }] } }, context)
    const inv = await purchases.Mutation.registerSupplierInvoice(null, { idempotencyKey: 'refstate-inv-0001', input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: '1', issueDate: '2026-03-31',
      lines: [{ receiptLineId: receipt.receipt.lines[0].id, qty: 30, unitPrice: '10000', taxCode: 'IVA_19', destination: 'TAXED' }] } }, context)

    if (!inv.success) throw new Error(`${inv.code}: ${inv.message}`)
  })
  afterAll(async () => { jest.useRealTimers(); await sandbox.teardown() })

  let pendingId: string

  it('solicitud de marzo (transferencia): queda PENDING_EXTERNAL y NO mueve libro, stock, kardex ni caja', async () => {
    at('2026-03-31T23:00:00-05:00')
    expect(await sell('R-1', 4)).toMatchObject({ success: true })
    const before = { ledger: await balances(), stock: await stockOf(), kardex: await count('stock_history'), entries: await count('journal_entries'), payments: await count('sale_payments') }

    at('2026-03-31T23:50:00-05:00')
    const refund = await request('R-1', 1)

    pendingId = refund.id
    expect(refund).toMatchObject({ status: 'PENDING_EXTERNAL', amountMinor: '2380000' })
    expect({ ledger: await balances(), stock: await stockOf(), kardex: await count('stock_history'), entries: await count('journal_entries'), payments: await count('sale_payments') }).toEqual(before)
  })

  it('una devolución pendiente bloquea otra solicitud de la misma venta', async () => {
    await expect(request('R-1', 1)).rejects.toMatchObject({ code: 'REFUND_PENDING_EXISTS' })
  })

  it('fallo al cerrar la confirmación (tras inventario y pago): revierte todo y la devolución sigue PENDING; el reintento aplica una sola vez', async () => {
    at('2026-04-01T09:00:00-05:00')
    const before = { ledger: await balances(), stock: await stockOf(), kardex: await count('stock_history'), entries: await count('journal_entries'), payments: await count('sale_payments') }
    const sequelize = sandbox.db.connect()
    const original = sequelize.query.bind(sequelize)
    let armed = true
    const spy = jest.spyOn(sequelize, 'query').mockImplementation((async (sql: unknown, options: unknown) => {
      if (armed && typeof sql === 'string' && sql.includes('SET "status"=\'COMPLETED\'')) { armed = false; throw new Error('FALLO_INDUCIDO') }

      return await original(sql as never, options as never)
    }) as never)

    await expect(supervisor().confirmExternal({ refundId: pendingId, externalReference: 'B1', externallyVerified: true, idempotencyKey: 'refstate-ok-0001' })).rejects.toThrow('FALLO_INDUCIDO')
    spy.mockRestore()
    expect({ ledger: await balances(), stock: await stockOf(), kardex: await count('stock_history'), entries: await count('journal_entries'), payments: await count('sale_payments') }).toEqual(before)
    expect((await lazy().refunds.preview('R-1')).pendingRefundId).toBe(pendingId)
    const ok = await supervisor().confirmExternal({ refundId: pendingId, externalReference: 'B1', externallyVerified: true, idempotencyKey: 'refstate-ok-0001' })

    expect(ok.status).toBe('COMPLETED')
    // Pedida el 31-mar, confirmada el 1-abr: los asientos llevan la fecha de CONFIRMACIÓN.
    expect(await balances('2026-04-01', '2026-04-01')).toEqual({ '1435': 10000, '2408': 3800, '4175': 20000, '6135': -10000, '138095': -23800 })
    expect(await balances('2026-03-31', '2026-03-31')).toMatchObject({ '4135': -80000 })
    expect(await stockOf()).toBe(27)
  })

  it('confirmar de nuevo: misma clave devuelve lo mismo sin efectos; otra clave se rechaza; cancelar tras confirmar se rechaza', async () => {
    const before = { ledger: await balances(), stock: await stockOf(), entries: await count('journal_entries'), kardex: await count('stock_history') }

    expect((await supervisor().confirmExternal({ refundId: pendingId, externalReference: 'B1', externallyVerified: true, idempotencyKey: 'refstate-ok-0001' })).status).toBe('COMPLETED')
    await expect(supervisor().confirmExternal({ refundId: pendingId, externalReference: 'B1', externallyVerified: true, idempotencyKey: 'refstate-ok-0002' })).rejects.toMatchObject({ code: 'REFUND_IDEMPOTENCY_CONFLICT' })
    await expect(supervisor().cancel({ refundId: pendingId, reason: 'tarde', idempotencyKey: 'refstate-cancel-0001' })).rejects.toMatchObject({ code: 'REFUND_INVALID_STATE' })
    expect({ ledger: await balances(), stock: await stockOf(), entries: await count('journal_entries'), kardex: await count('stock_history') }).toEqual(before)
  })

  it('cancelar una pendiente no deja efectos; no se puede confirmar después; nunca confirmada permanece PENDING sin pasivo en libros', async () => {
    at('2026-04-02T09:00:00-05:00')
    expect(await sell('R-2', 2)).toMatchObject({ success: true })
    const before = { ledger: await balances(), stock: await stockOf(), entries: await count('journal_entries') }
    const pending = await request('R-2', 2)
    const cancelled = await supervisor().cancel({ refundId: pending.id, reason: 'Cliente desiste', idempotencyKey: 'refstate-cancel-0002' })

    expect(cancelled.status).toBe('CANCELLED')
    expect({ ledger: await balances(), stock: await stockOf(), entries: await count('journal_entries') }).toEqual(before)
    await expect(supervisor().confirmExternal({ refundId: pending.id, externalReference: 'X', externallyVerified: true, idempotencyKey: 'refstate-ok-0003' })).rejects.toMatchObject({ code: 'REFUND_INVALID_STATE' })
    // Tras cancelar se puede volver a solicitar (nuevo registro, clave nueva) y dejarla sin confirmar.
    const again = await request('R-2', 2)

    expect(again.status).toBe('PENDING_EXTERNAL')
    at('2026-06-30T09:00:00-05:00') // 89 días después: sin vencimiento ni efecto automático
    expect((await lazy().refunds.preview('R-2')).pendingRefundId).toBe(again.id)
    expect({ ledger: await balances(), stock: await stockOf() }).toEqual({ ledger: before.ledger, stock: before.stock })
  })

  it('pago mixto por la API con la compuerta cerrada: se rechaza sin ninguna venta, pago, asiento ni cambio de stock', async () => {
    const gate = jest.replaceProperty(require('../../status_order/application/sale-payment-registration'), 'SPLIT_PAYMENTS', { enabled: false })

    at('2026-04-03T09:00:00-05:00')
    const before = { ledger: await balances(), stock: await stockOf(), kardex: await count('stock_history'), entries: await count('journal_entries'), payments: await count('sale_payments'), cash: await count('cash_movements') }
    const sale = await lazy().orders.Mutation.registerSalesStore(null, { input: [{ pId: productId, shoppingCartRefCode: 'CART-MIX', refCodePid: 'REF-MIX', cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: 'MIX-1', shoppingCartRefCode: 'CART-MIX', payId: cashId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: 23800,
      paymentInputs: [
        { methodId: cashId, amountApplied: '10000.00', cashTendered: '10000.00', expectedChange: '0.00', idempotencyKey: 'refstate-mix-cash', confirmed: true },
        { methodId: transferId, amountApplied: '13800.00', idempotencyKey: 'refstate-mix-trf', confirmed: true, authorizationReference: 'M1' }] }, context)

    expect(sale).toMatchObject({ success: false })
    expect(sale.errors?.[0]?.type ?? sale.code).toBe('PAYMENT_SPLIT_NOT_ENABLED')
    gate.restore()
    expect({ ledger: await balances(), stock: await stockOf(), kardex: await count('stock_history'), entries: await count('journal_entries'), payments: await count('sale_payments'), cash: await count('cash_movements') }).toEqual(before)
    const views = await (require('../../status_order/infrastructure/persistence/sale-history.views') as typeof import('../../status_order/infrastructure/persistence/sale-history.views')).saleViewsForTenant(t())

    expect(await q(`SELECT 1 FROM ${views.orders} WHERE "pCodeRef"='MIX-1'`)).toEqual([])
  })

  it('R-01: una pendiente es visible y recuperable: lista con antigüedad (servicio y GraphQL), diagnóstico; otra instancia la confirma una sola vez', async () => {
    at('2026-04-04T09:00:00-05:00')
    expect(await sell('R-3', 1)).toMatchObject({ success: true })
    const pending = await request('R-3', 1)

    expect(pending.status).toBe('PENDING_EXTERNAL')
    at('2026-04-20T10:00:00-05:00')
    const list = await lazy().refunds.pending(50) as Array<{ saleReference: string, amountMinor: string, ageDays: number }>

    // R-2 (pendiente desde el 2-abr en la prueba anterior) y R-3 (4-abr), la más antigua primero.
    expect(list.map(item => [item.saleReference, item.amountMinor, item.ageDays])).toEqual([['R-2', '4760000', 18], ['R-3', '2380000', 16]])
    // GraphQL con el mismo permiso que la consulta por venta.
    const resolvers = require('../../sales_refunds/interfaces/graphql/resolvers/sale-refunds.resolver').saleRefundsResolvers ?? Object.values(require('../../sales_refunds/interfaces/graphql/resolvers/sale-refunds.resolver'))[0]
    const viaApi = await resolvers.Query.getPendingSaleRefunds(null, { limit: 10 }, context)

    expect(viaApi.map((item: { saleReference: string }) => item.saleReference)).toEqual(['R-2', 'R-3'])
    // Diagnóstico de solo lectura.
    const report = await require('../infrastructure/accounting-integrity').runAccountingDiagnostics(sandbox.db.connect(), { schema: t(), idStore: STORE })
    const pendingCheck = report.checks.find((c: { key: string }) => c.key === 'pendingRefunds')

    expect(pendingCheck).toMatchObject({ status: 'WARN', count: 2, detail: { amountMinor: '7140000' } })
    // Recuperación: otra instancia del servicio (como tras reiniciar) ve el mismo estado y puede confirmarla una sola vez.
    const fresh = require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory({ id: 'supervisor-ref', storeId: STORE }).refunds
    const before = await count('journal_entries')

    expect((await fresh.confirmExternal({ refundId: pending.id, externalReference: 'R3', externallyVerified: true, idempotencyKey: 'refstate-ok-r3' })).status).toBe('COMPLETED')
    expect((await fresh.confirmExternal({ refundId: pending.id, externalReference: 'R3', externallyVerified: true, idempotencyKey: 'refstate-ok-r3' })).status).toBe('COMPLETED')
    expect(await count('journal_entries')).toBe(before + 2) // REFUND_PAYMENT + REFUND_COST, una sola vez
    expect((await lazy().refunds.pending(50)).map((item: { saleReference: string }) => item.saleReference)).toEqual(['R-2'])
  })
})
