/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * H-04 y H-02 sobre un tenant SQLite real, con el perfil fiscal REAL (StoreSettings + perfil legal, sin dobles):
 * un responsable que no definió impuestos no hace su primera venta y no deja rastro; definido, el IVA llega a 2408.
 */
const STORE = 'store-tax-decision-it'
const owner = { id: 'owner-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, owner)

jest.setTimeout(180_000)

const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(owner),
  orders: require('../interfaces/graphql/resolvers/order.resolver').orderResolvers,
  setup: require('../../store_setup/interfaces/graphql/store-setup.resolver').storeSetupResolvers,
  config: require('../../app_configurations/main/factories/app-configuration-services.factory').AppConfigurationServices,
  tables: require('../../tables/application/table-sessions.service') as typeof import('../../tables/application/table-sessions.service'),
  pending: require('../../pending_sales/main/factories/pending-sales.factory')
})
const context = {
  restaurant: STORE,
  User: { id: owner.id, restaurant: { idStore: STORE } },
  access: { idStore: STORE, isOwner: true, permissions: {} },
  pubsub: { publish: jest.fn(async () => undefined) }
}
const TABLE = '44444444-4444-4444-8444-444444444444'

describe('Decisión de impuestos antes de cobrar', () => {
  let sessionId: string
  let cashId: string
  let pId: string
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const rows = async (sql: string, replacements: Record<string, unknown> = {}) =>
    await sandbox.db.connect().query(sql, { type: 'SELECT' as never, replacements }) as Array<Record<string, unknown>>
  const count = async (name: string) => Number((await rows(`SELECT COUNT(*) AS "n" FROM ${table(name)}`))[0].n)
  /** Todo lo que un cobro escribe: unidades, caja, libro, ventas, pagos, reservas y cuenta de la mesa. */
  const footprint = async () => ({
    stock: Number((await rows(`SELECT "stock" FROM ${table('product_models')} WHERE "pId"=:pId`, { pId }))[0].stock),
    cash: String((await lazy().cash.operations.getSession(sessionId)).expectedBalanceMinor),
    sales: await count('sale_index'), payments: await count('sale_payments'), entries: await count('journal_entries'),
    lines: await count('journal_entry_lines'), kardex: await count('stock_history'), movements: await count('cash_movements'),
    reservations: await rows(`SELECT "quantity","consumedQty","releasedQty","status" FROM ${table('inventory_reservations')}`),
    tabs: await rows(`SELECT "status","version" FROM ${table('table_sessions')}`)
  })
  const sell = (ref: string, extra: Record<string, unknown> = {}) => lazy().orders.Mutation.registerSalesStore(null, {
    input: [{ pId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
    pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: 11900,
    paymentInput: { methodId: cashId, amountApplied: '11900.00', cashTendered: '11900.00', expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true },
    ...extra
  }, context)
  const ledger = async (ref: string): Promise<Record<string, bigint>> => {
    const [{ saleId }] = await rows(`SELECT "saleId" FROM ${table('sale_index')} WHERE "pCodeRef"=:ref`, { ref })
    const lines = await rows(`SELECT a."code", l."debitMinor" AS "d", l."creditMinor" AS "c" FROM ${table('journal_entry_lines')} l
      JOIN ${table('accounting_accounts')} a ON a."id"=l."accountId" WHERE l."saleId"=:saleId`, { saleId })

    return Object.fromEntries(lines.map(line => [line.code, BigInt(String(line.d)) - BigInt(String(line.c))]))
  }
  const setting = (key: string, value: unknown) => ({ scope: 'STORE', ownerId: STORE, componentName: 'StoreSettings', key, value, actorId: owner.id })
  const regime = async (taxRegime: string, personType = 'NATURAL') => {
    await sandbox.db.models.StoreLegalProfile.schema('public').update({ taxRegime, personType }, { where: { idStore: STORE } })
  }
  const legalProfile = async (taxRegime: string) => {
    const at = new Date()

    await sandbox.db.models.StoreLegalProfile.schema('public').create({
      idStore: STORE, personType: 'NATURAL', documentType: 'CC', documentNumber: '1000', businessName: 'Tienda',
      taxRegime, termsVersion: '1', acceptedTermsAt: at, acceptedPrivacyAt: at, acceptedFundsOriginAt: at
    })
  }
  const taxStep = async () => (await lazy().setup.Query.storeSetupStatus(null, null, context)).steps.find((step: { key: string }) => step.key === 'taxes')

  beforeAll(async () => {
    await sandbox.setup()
    const Countries = sandbox.db.models.Countries.schema('public')
    const colombia = (await Countries.findOne({ where: { cCalCod: '57' } })) ?? await Countries.create({ cName: 'Colombia', cCalCod: '57' })

    await sandbox.db.models.Store.schema('public').update({ cId: colombia.get('cId') }, { where: { idStore: STORE } })
    const { cash } = lazy()
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })

    cashId = (await cash.financialMethodReader.findAll(STORE)).find((method: { financialKind: string }) => method.financialKind === 'CASH').payId
    sessionId = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashId] })).id
    pId = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pName: 'Gravado', pCode: 'G-1', ProPrice: 11900, pState: 1, sTateLogistic: 1, idStore: STORE, manageStock: true, stock: 20, taxCode: null, priceIncludesTax: true
    })).get('pId'))
    const now = new Date().toISOString()

    await sandbox.db.connect().query(`INSERT INTO ${table('store_tables')} ("tableId","tableName","seats","section","tableState","createdAt","updatedAt") VALUES (:id,'Mesa 1',4,'Salón',1,:now,:now)`, { replacements: { id: TABLE, now } })
  })
  afterAll(() => sandbox.teardown())

  it('responsable sin definir y sin ventas: no cobra venta directa, mesa ni pedido en espera, y no toca unidades, caja ni libro', async () => {
    const { TableSessionService } = lazy().tables
    const { SequelizeTableSessionRepository } = require('../../tables/infrastructure/repositories/sequelize-table-session.repository')
    const { SequelizeSessionCatalog } = require('../../tables/infrastructure/catalog/sequelize-session-catalog')
    const service = new TableSessionService(STORE, new SequelizeTableSessionRepository(STORE), new SequelizeSessionCatalog(STORE), { publish: () => undefined })
    const tab = (await service.open({ tableId: TABLE }, { id: owner.id, storeId: STORE })).session

    await legalProfile('RESPONSABLE_IVA')
    await service.addItems({ sessionId: tab.sessionId, items: [{ pId, quantity: 1 }] }, { id: owner.id, storeId: STORE })
    const before = await footprint()

    expect(before.reservations).toEqual([expect.objectContaining({ status: 'ACTIVE' })])
    for (const [ref, extra] of [['RESP-1', {}], ['RESP-MESA', { tableId: TABLE, tableSessionId: tab.sessionId }], ['RESP-ESPERA', { pendingSaleId: 'order_pending_0001' }]] as const) {
      const result = await sell(ref, extra)

      expect(result).toMatchObject({ success: false, errors: [{ type: 'TAX_DECISION_REQUIRED', path: ['taxEnabled'] }] })
      expect(result.message).toContain('Configuración > General > Impuestos')
      // pkg-hook trata ese texto como cobro dudoso y dejaría la caja bloqueada: este rechazo es definitivo.
      expect(result.message).not.toMatch(/referencia.*(existe|original)|verifica.*pago original|idempotenc/i)
    }
    expect(await footprint()).toEqual(before)
    await sandbox.db.models.StoreLegalProfile.schema('public').destroy({ where: { idStore: STORE }, force: true })
  })

  it('sin perfil legal vende como antes; el paso de impuestos es obligatorio solo hasta la primera venta', async () => {
    expect(await taxStep()).toMatchObject({ required: true, done: false, missing: ['taxDecision', 'buyerDocument'] })
    expect(await sell('SIN-PERFIL')).toMatchObject({ success: true })
    expect(await ledger('SIN-PERFIL')).toMatchObject({ 1105: 1190000n, 4135: -1190000n })
    expect(await taxStep()).toMatchObject({ required: false, done: false })
  })

  it('no responsable sin definir: vende igual que antes, sin 2408', async () => {
    await legalProfile('NO_RESPONSABLE_IVA')
    expect(await sell('NO-RESP')).toMatchObject({ success: true })
    const entry = await ledger('NO-RESP')

    expect(entry).toMatchObject({ 1105: 1190000n, 4135: -1190000n })
    expect(entry[2408]).toBeUndefined()
  })

  it('responsable sin definir que ya vende: sigue cobrando sin 2408 y el perfil lo advierte', async () => {
    await regime('RESPONSABLE_IVA')
    const { loadTaxProfile } = require('../../taxes/infrastructure/load-tax-profile') as typeof import('../../taxes/infrastructure/load-tax-profile')
    const { withSalesHistory } = require('../../taxes/infrastructure/sales-history') as typeof import('../../taxes/infrastructure/sales-history')
    const { blocksSaleByTaxDecision, isTaxDecisionPending } = require('../../taxes/domain/tax-profile') as typeof import('../../taxes/domain/tax-profile')
    const current = await withSalesHistory(STORE, await loadTaxProfile(STORE))

    expect([isTaxDecisionPending(current), blocksSaleByTaxDecision(current)]).toEqual([true, false])
    expect(await sell('YA-VENDE')).toMatchObject({ success: true })
    expect((await ledger('YA-VENDE'))[2408]).toBeUndefined()
  })

  it('definido en «no» se respeta: cobra sin impuesto', async () => {
    await lazy().config.upsert.execute(setting('taxEnabled', false))
    expect(await sell('RESP-NO')).toMatchObject({ success: true })
    expect((await ledger('RESP-NO'))[2408]).toBeUndefined()
    // Restablecer el ajuste vuelve a dejarlo sin definir: con ventas previas, solo advierte.
    await lazy().config.reset.execute({ scope: 'STORE', ownerId: STORE, componentName: 'StoreSettings', key: 'taxEnabled' }, owner.id)
    expect(await sell('RESP-RESET')).toMatchObject({ success: true })
  })

  it('activado: 11.900 con IVA incluido → 10.000 a ingresos y 1.900 a 2408', async () => {
    await lazy().config.upsertMany.execute([setting('taxActivity', 'RETAIL_IVA'), setting('taxDefaultCode', 'IVA_19'), setting('pricesIncludeTax', true), setting('taxEnabled', true)])
    const before = await footprint()

    expect(await sell('RESP-SI')).toMatchObject({ success: true })
    expect(await ledger('RESP-SI')).toMatchObject({ 1105: 1190000n, 4135: -1000000n, 2408: -190000n })
    const after = await footprint()

    expect([after.stock, BigInt(after.cash)]).toEqual([before.stock - 1, BigInt(before.cash) + 1190000n])
  })

  it('declaración del documento al comprador: exige aceptar la advertencia, guarda autor e historial y se revisa si el perfil cambia', async () => {
    const { Query, Mutation } = lazy().setup
    const declare = (mode: string, acknowledgeWarning?: boolean) => Mutation.declareBuyerDocument(null, { mode, acknowledgeWarning }, context)

    await regime('NO_RESPONSABLE_IVA')
    expect(await Query.buyerDocument(null, null, context)).toMatchObject({ mode: null, notObligedWarning: null, needsReview: false, electronicInvoicing: false })
    expect(await declare('NOT_OBLIGED')).toMatchObject({ success: true })
    expect(await Query.buyerDocument(null, null, context)).toMatchObject({
      mode: 'NOT_OBLIGED', statement: 'No estoy obligado a facturar (lo confirmé con mi contador)', declaredBy: 'owner-1', declaredAt: expect.any(Date), needsReview: false
    })
    expect(await taxStep()).toMatchObject({ done: true, missing: [] })

    await regime('RESPONSABLE_IVA', 'JURIDICA')
    expect(await Query.buyerDocument(null, null, context)).toMatchObject({ needsReview: true, notObligedWarning: expect.stringContaining('responsable de IVA y persona jurídica') })
    expect(await taxStep()).toMatchObject({ done: false, missing: ['buyerDocument'] })
    expect(await declare('NOT_OBLIGED')).toMatchObject({ success: false, code: 'WARNING_NOT_ACKNOWLEDGED' })
    expect(await declare('NOT_OBLIGED', true)).toMatchObject({ success: true })
    expect(await Query.buyerDocument(null, null, context)).toMatchObject({ needsReview: false })
    expect(await declare('EXTERNAL_SYSTEM')).toMatchObject({ success: true })

    const events = await lazy().config.getEvents.execute({ scope: 'STORE', ownerId: STORE, componentName: 'BuyerDocument', limit: 10, offset: 0 }) as Array<{ actorId: string, createdAt: unknown, newValue: unknown }>

    expect(events).toHaveLength(3)
    expect(events.every(event => event.actorId === owner.id && Boolean(event.createdAt))).toBe(true)
    // Un empleado ve el modo (recordatorio en caja), no quién lo declaró.
    expect(await Query.buyerDocument(null, null, { ...context, access: { ...context.access, isOwner: false } })).toMatchObject({ mode: 'EXTERNAL_SYSTEM', declaredBy: null })
    await expect(lazy().config.upsert.execute({ ...setting('declaration', { mode: 'OTRO' }), componentName: 'BuyerDocument' })).rejects.toThrow('no es válida')
  })

  it('el rótulo no fiscal sale en la consulta del comprobante y desaparece con documento expedido', async () => {
    const { nonFiscalLegend } = lazy().orders.Type.StoreOrders

    expect(await nonFiscalLegend({ pCodeRef: 'RESP-SI' }, {}, context)).toBe('Comprobante interno. No es factura ni documento equivalente.')
    const document = require('../../electronic_invoicing/main/sale-receipt-document')
    const spy = jest.spyOn(document, 'saleReceiptDocument')

    spy.mockResolvedValueOnce({ official: true })
    expect(await nonFiscalLegend({ pCodeRef: 'RESP-SI' }, {}, context)).toBeNull()
    spy.mockResolvedValueOnce({ official: false })
    expect(await nonFiscalLegend({ pCodeRef: 'RESP-SI' }, {}, context)).toContain('Comprobante interno')
    spy.mockRejectedValueOnce(new Error('database is locked'))
    expect(await nonFiscalLegend({ pCodeRef: 'RESP-SI' }, {}, context)).toContain('Comprobante interno')
    spy.mockRestore()
  })
})
