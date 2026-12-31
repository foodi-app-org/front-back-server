/** @jest-environment node */
import { randomUUID } from 'node:crypto'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import { crc16 } from '../domain/emv-qr'
import type { advanceBook as AdvanceBook } from '../infrastructure/advance-book'
import type { stockHold as StockHold } from '../infrastructure/stock-hold'
import { NequiSimulator } from './nequi-simulator'

/** Cobro con QR verificado de punta a punta: resolver → servicio → pasarela real con transporte simulado → venta oficial en SQLite. */
const STORE = '3f6c1a52-7a0e-4c1b-9a51-0d1f6a7e0a01'
const OTHER = '3f6c1a52-7a0e-4c1b-9a51-0d1f6a7e0b02'
const cashier = { id: 'cashier-w', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)
// Después del sandbox: la capa de datos elige el motor al importarse.
const advanceBook: typeof AdvanceBook = (...input) => require('../infrastructure/advance-book').advanceBook(...input)
const stockHold: typeof StockHold = (...input) => require('../infrastructure/stock-hold').stockHold(...input)

jest.setTimeout(240_000)
process.env.POS_NEQUI_ENVIRONMENT = 'QA'
process.env.POS_FISCAL_MASTER_KEY = Buffer.alloc(32, 7).toString('base64')

type Row = Record<string, any>
type Shop = { store: string, operator: string, sessionId: string, wallet: string, cash: string, product: string, /** Permisos de un empleado; sin ellos, el propietario. */ can?: Record<string, string[]> }

describe('cobros con QR verificado — integración SQLite', () => {
  const nequi = new NequiSimulator({ 'client-a': 'secret-a', 'client-a2': 'secret-a2', 'client-b': 'secret-b', 'client-b2': 'secret-b2' })
  let a: Shop
  let b: Shop
  const lazy = () => ({
    resolvers: require('../interfaces/graphql/wallet-payments.resolver').walletPaymentsResolvers,
    orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
    factory: require('../main/wallet.factory') as typeof import('../main/wallet.factory'),
    worker: require('../main/wallet-worker') as typeof import('../main/wallet-worker'),
    cash: (shop: Shop) => require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory({ id: shop.operator, storeId: shop.store })
  })
  const select = async (sql: string, replacements: Row = {}): Promise<Row[]> => await sandbox.db.connect().query(sql, { type: 'SELECT', replacements }) as Row[]
  const t = (name: string, store = STORE): string => `"${require('@shared/utils/tenant.utils').getTenantName(store)}.${name}"`
  const context = (shop: Shop) => ({ restaurant: shop.store, User: { id: shop.operator, restaurant: { idStore: shop.store } }, access: { idStore: shop.store, isOwner: !shop.can, eId: null, role: null, permissions: shop.can ?? {} }, pubsub: { publish: jest.fn(async () => undefined) } })
  const call = async (name: string, args: Row, shop = a): Promise<any> => { const { resolvers } = lazy()

 return await (resolvers.Mutation[name] ?? resolvers.Query[name])(null, args, context(shop)) }
  const code = async (work: Promise<unknown>): Promise<string> => await work.then(() => 'OK', error => String(error.extensions?.code ?? error.message))
  /** Las mismas variables que el POS envía a registerSalesStore. */
  const sale = (ref: string, units: number, shop = a, cashPart = 0): Row => {
    const total = units * 100
    const payment = { methodId: shop.wallet, amountApplied: (total - cashPart).toFixed(2), idempotencyKey: `payment:${ref}`, confirmed: true }

    return {
      input: [{ pId: shop.product, shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}`, cantProducts: units, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: shop.wallet, cashSessionId: shop.sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: total,
      ...(cashPart ? { paymentInputs: [payment, { methodId: shop.cash, amountApplied: cashPart.toFixed(2), cashTendered: cashPart.toFixed(2), expectedChange: '0.00', idempotencyKey: `cash:${ref}`, confirmed: true }] } : { paymentInput: payment })
    }
  }
  const register = async (command: Row, shop = a): Promise<Row> => await lazy().orders.Mutation.registerSalesStore(null, command, context(shop))
  const snapshot = async (shop = a) => {
    const [sales] = await select(`SELECT count(*) AS n FROM ${t('sale_index', shop.store)}`)
    const kinds = await select(`SELECT "paymentKind" AS kind, sum("amountAppliedMinor") AS minor FROM ${t('sale_payments', shop.store)} WHERE "status"='CONFIRMED' GROUP BY 1`)
    const [books] = await select(`SELECT COALESCE(sum("debitMinor"),0) AS d, COALESCE(sum("creditMinor"),0) AS c, count(DISTINCT "entryId") AS n FROM ${t('journal_entry_lines', shop.store)}`)
    const [stock] = await select(`SELECT "stock" FROM ${t('product_models', shop.store)} WHERE "pId"=:id`, { id: shop.product })

    expect(Number(books.d)).toBe(Number(books.c))

    return {
      sales: Number(sales.n), wallet: Number(kinds.find(row => row.kind === 'DIGITAL_WALLET')?.minor ?? 0), cash: Number(kinds.find(row => row.kind === 'CASH')?.minor ?? 0), entries: Number(books.n),
      stock: Number(stock.stock), drawer: Number((await lazy().cash(shop).operations.getSession(shop.sessionId)).expectedBalanceMinor)
    }
  }
  /** Vence la espera entre consultas sin dormir la prueba. */
  const due = async (shop = a): Promise<void> => {
    await sandbox.db.connect().query(`UPDATE ${t('wallet_attempts', shop.store)} SET "nextCheckAtMs"=0 WHERE "nextCheckAtMs" IS NOT NULL AND "status"<>'REQUESTING'`)
    await sandbox.db.connect().query(`UPDATE ${t('wallet_checkouts', shop.store)} SET "nextSettleAtMs"=0 WHERE "nextSettleAtMs" IS NOT NULL`)
  }
  const refresh = async (id: string, shop = a): Promise<any> => { await due(shop)

 return await call('refreshWalletCheckout', { id }, shop) }
  const incidents = async (checkoutId: string): Promise<string[]> => (await call('walletIncidents', {})).filter((row: Row) => row.checkoutId === checkoutId).map((row: Row) => row.kind)
  const openShop = async (store: string, operator: string, client: string, nit: string): Promise<Shop> => {
    const { cash } = lazy()
    const services = cash({ store, operator } as Shop)
    const tenant = require('@shared/utils/tenant.utils').getTenantName(store)
    const drawer = await services.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })
    const method = await sandbox.db.models.PaymentMethod.schema(tenant).create({ name: 'Nequi QR', icon: 'IconQr', type: 'STATIC', paymentPriority: 30, state: 'active' })
    const wallet = String(method.get('payId'))

    await sandbox.db.connect().query(`UPDATE ${t('payment_methods', store)} SET "financialKind"='DIGITAL_WALLET' WHERE "payId"=:wallet`, { replacements: { wallet } })
    const cashId = (await services.financialMethodReader.findAll(store)).find((m: Row) => m.financialKind === 'CASH').payId
    const { id: sessionId } = await services.operations.open({ registerId: drawer.id, details: [{ denominationMinor: '5000000', quantity: 2 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: `open-${store}`, selectedPaymentMethodIds: [cashId, wallet] })
    const product = String((await sandbox.db.models.Product.schema(tenant).create({ pName: 'Unidad', pCode: 'U-1', ProPrice: 100, pState: 1, idStore: store, manageStock: true, stock: 100_000 })).get('pId'))
    const shop = { store, operator, sessionId, wallet, cash: cashId, product }

    expect(await call('saveWalletAccount', { input: { payId: wallet, merchantCode: nit, clientId: client, clientSecret: client.replace('client', 'secret'), apiKey: `key-${client}` } }, shop)).toMatchObject({ enabled: true, environment: 'QA', merchantCode: nit })

    return shop
  }

  beforeAll(async () => {
    await sandbox.setup()
    const { NequiGateway } = require('../infrastructure/nequi/nequi-gateway') as typeof import('../infrastructure/nequi/nequi-gateway')

    lazy().factory.configureWallet({ gateway: new NequiGateway(nequi.transport) })
    await sandbox.db.models.User.schema('public').create({ id: 'owner-b', email: 'b@test.local', name: 'b' })
    await sandbox.db.models.Store.schema('public').create({ idStore: OTHER, id: 'owner-b', storeName: 'Otra tienda', deliveryTimeMinutes: 30, emailStore: 'b@test.local', storePhone: '3000000001' })
    await (await sandbox.db.umzug.createUmzugMigrator(require('@shared/utils/tenant.utils').getTenantName(OTHER))).up()
    a = await openShop(STORE, cashier.id, 'client-a', 'NIT_1')
    b = await openShop(OTHER, 'owner-b', 'client-b', 'NIT_2')
  })
  afterEach(() => { nequi.fault = null; nequi.beforeStatus = null; nequi.beforeReverse = null; jest.restoreAllMocks() })
  afterAll(() => sandbox.teardown())

  it('$45.800: el QR no es ingreso; la confirmación deja un pago, saldo cero y venta registrada', async () => {
    const before = await snapshot()
    const command = sale('W-1', 458)
    const opened = await call('startWalletCheckout', { sale: command })

    expect(opened).toMatchObject({ status: 'OPEN', outstandingMinor: '4580000', receivedMinor: '0', environment: 'QA', attempt: { status: 'PENDING', amountMinor: '4580000' } })
    expect(await snapshot()).toEqual(before)
    expect(await refresh(opened.id)).toMatchObject({ status: 'OPEN', outstandingMinor: '4580000', saleId: null })
    expect(await snapshot()).toEqual(before)

    nequi.pay(opened.attempt.qrValue)
    const paid = await refresh(opened.id)

    expect(paid).toMatchObject({ status: 'COMPLETED', outstandingMinor: '0', receivedMinor: '4580000', attempt: { status: 'APPROVED', qrValue: null }, receipts: [{ status: 'APPLIED', externalId: expect.stringMatching(/^M\d+$/) }] })
    const after = await snapshot()

    expect(after).toMatchObject({ sales: before.sales + 1, wallet: before.wallet + 4_580_000, cash: before.cash, drawer: before.drawer, stock: before.stock - 458 })
    // La caja envía después las mismas variables: recibe la venta original y nada se repite.
    expect(await register(command)).toMatchObject({ success: true, message: 'Sale already registered' })
    expect(await call('startWalletCheckout', { sale: command })).toMatchObject({ id: opened.id, status: 'COMPLETED' })
    expect(await snapshot()).toEqual(after)
    const report = await lazy().cash(a).operations.report(a.sessionId)

    expect(JSON.stringify(report, (_key, value) => typeof value === 'bigint' ? value.toString() : value)).toContain('4580000')
    const [link] = await select(`SELECT p."saleId" AS sale, r."saleId" AS receipt FROM ${t('wallet_receipts')} r JOIN ${t('sale_payments')} p ON p."id"=r."salePaymentId" WHERE r."checkoutId"=:id`, { id: opened.id })

    expect(link).toEqual({ sale: paid.saleId, receipt: paid.saleId })
  })

  it('doble toque: un solo cobro y un solo QR', async () => {
    const command = sale('W-2', 10)
    const generated = nequi.count('generateCodeQR')
    const [first, second] = await Promise.all([call('startWalletCheckout', { sale: command }), call('startWalletCheckout', { sale: command })])

    expect(first.id).toBe(second.id)
    expect(nequi.count('generateCodeQR')).toBe(generated + 1)
    expect((await call('startWalletCheckout', { sale: command })).attempts).toHaveLength(1)
  })

  it('dos confirmaciones simultáneas: un pago y un cierre', async () => {
    const before = await snapshot()
    const opened = await call('startWalletCheckout', { sale: sale('W-3', 20) })

    nequi.pay(opened.attempt.qrValue)
    const { service } = lazy().factory.walletContext(STORE)

    await Promise.all([1, 2, 3, 4].map(async () => { await service.check(opened.attempt.id, true) }))
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ status: 'COMPLETED', problem: null })
    expect(await snapshot()).toMatchObject({ sales: before.sales + 1, wallet: before.wallet + 200_000, stock: before.stock - 20 })
    expect(await incidents(opened.id)).toEqual([])
  })

  it('abono de $20.000 a una venta de $50.000: quedan $30.000 y la venta se registra al completarlos', async () => {
    const before = await snapshot()
    const command = sale('W-4', 500)
    const opened = await call('startWalletCheckout', { sale: command, amount: '20000' })

    nequi.pay(opened.attempt.qrValue)
    expect(await refresh(opened.id)).toMatchObject({ status: 'OPEN', receivedMinor: '2000000', outstandingMinor: '3000000', receipts: [{ status: 'HELD' }] })
    expect(await snapshot()).toEqual(before)
    expect(await code(call('startWalletCheckout', { sale: command, amount: '30000.01' }))).toBe('WALLET_AMOUNT_INVALID')
    // Tras recargar la caja solo se conoce la referencia: el servidor guarda la venta.
    expect(await call('walletCheckout', { saleReference: 'W-4' })).toMatchObject({ id: opened.id })
    const rest = await call('nextWalletQr', { id: opened.id })

    expect(rest.attempt.amountMinor).toBe('3000000')
    nequi.pay(rest.attempt.qrValue)
    expect(await refresh(opened.id)).toMatchObject({ status: 'COMPLETED', outstandingMinor: '0', receipts: [{ status: 'APPLIED' }, { status: 'APPLIED' }] })
    expect(await snapshot()).toMatchObject({ sales: before.sales + 1, wallet: before.wallet + 5_000_000 })
  })

  it('$85.000 con $30.000 en efectivo: el QR es solo por los $55.000 restantes', async () => {
    const before = await snapshot()
    const opened = await call('startWalletCheckout', { sale: sale('W-5', 850, a, 30_000) })

    expect(opened).toMatchObject({ saleTotalMinor: '8500000', outstandingMinor: '5500000', attempt: { amountMinor: '5500000' } })
    nequi.pay(opened.attempt.qrValue)
    expect(await refresh(opened.id)).toMatchObject({ status: 'COMPLETED', outstandingMinor: '0' })
    expect(await snapshot()).toMatchObject({ sales: before.sales + 1, wallet: before.wallet + 5_500_000, cash: before.cash + 3_000_000, drawer: before.drawer + 3_000_000 })
  })

  describe('venta mixta: devolver y cancelar', () => {
    const owner = (id = a.operator) => require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory({ id, storeId: a.store }).refunds
    /** Dinero, libro e inventario; los pagos con signo. */
    const books = async () => {
      const [stock] = await select(`SELECT "stock" FROM ${t('product_models')} WHERE "pId"=:id`, { id: a.product })
      const paid = await select(`SELECT "paymentKind" AS kind, SUM(CASE WHEN "direction"='REFUND' THEN -"settlementAmountMinor" ELSE "settlementAmountMinor" END) AS minor FROM ${t('sale_payments')} WHERE "status"='CONFIRMED' GROUP BY 1`)
      const [ledger] = await select(`SELECT SUM("debitMinor") AS d, SUM("creditMinor") AS c, COUNT(DISTINCT "entryId") AS n FROM ${t('journal_entry_lines')}`)

      expect(Number(ledger.d)).toBe(Number(ledger.c))

      return { stock: Number(stock.stock), cash: Number(paid.find(row => row.kind === 'CASH')?.minor ?? 0), wallet: Number(paid.find(row => row.kind === 'DIGITAL_WALLET')?.minor ?? 0), entries: Number(ledger.n),
        drawer: Number((await lazy().cash(a).operations.getSession(a.sessionId)).expectedBalanceMinor) }
    }
    const change = (from: Row, to: Row): Row => Object.fromEntries(Object.keys(to).map(key => [key, to[key] - from[key]]))
    const sellMixed = async (ref: string): Promise<Row> => {
      const opened = await call('startWalletCheckout', { sale: sale(ref, 850, a, 30_000) })

      nequi.pay(opened.attempt.qrValue)

      return await refresh(opened.id)
    }
    const line = async (ref: string): Promise<string> => (await owner().preview(ref)).lines[0].shoppingCartId

    it('devolución parcial en efectivo, el resto por los dos medios, y nunca más de lo que entró por cada uno', async () => {
      const start = await books()
      const checkout = await sellMixed('MX-1')

      expect(change(start, await books())).toEqual({ stock: -850, cash: 3_000_000, wallet: 5_500_000, entries: expect.any(Number), drawer: 3_000_000 })
      const sold = await books()
      const items = [{ shoppingCartId: await line('MX-1'), quantity: 100, disposition: 'RESTOCK' }]

      expect(await owner().preview('MX-1')).toMatchObject({ paymentKind: 'CASH', paymentKinds: expect.arrayContaining(['CASH', 'DIGITAL_WALLET']), remainingRefundableMinor: '8500000' })
      expect(await owner().quoteCash({ saleReference: 'MX-1', scope: 'SELECTED', items, cashSessionId: a.sessionId })).toMatchObject({ amountMinor: '1000000', cashMinor: '1000000', electronicMinor: '0' })
      const first = await owner().request({ saleReference: 'MX-1', scope: 'SELECTED', items, cashSessionId: a.sessionId, reason: 'Parcial', idempotencyKey: 'mx-1-a' })

      expect(first).toMatchObject({ status: 'COMPLETED', legs: [{ paymentKind: 'CASH', amountMinor: '1000000', paymentId: expect.any(String) }] })
      expect(change(sold, await books())).toMatchObject({ stock: 100, cash: -1_000_000, wallet: 0, drawer: -1_000_000 })

      const middle = await books()
      const rest = { saleReference: 'MX-1', scope: 'FULL_REMAINING', cashSessionId: a.sessionId }

      expect(await owner().quoteCash(rest)).toMatchObject({ amountMinor: '7500000', cashMinor: '2000000', electronicMinor: '5500000', roundingMinor: '0' })
      expect(await code(owner().request({ ...rest, expectedCashMinor: '7500000', reason: 'Resto', idempotencyKey: 'mx-1-x' }))).not.toBe('OK')
      const pending = await owner().request({ ...rest, expectedCashMinor: '2000000', reason: 'Resto', idempotencyKey: 'mx-1-b' })

      expect(pending).toMatchObject({ status: 'PENDING_EXTERNAL', legs: [{ paymentKind: 'CASH', amountMinor: '2000000', paymentId: null }, { paymentKind: 'DIGITAL_WALLET', amountMinor: '5500000', paymentId: null }] })
      // Hasta que alguien confirme la parte de Nequi no sale ni el efectivo.
      expect(await books()).toEqual(middle)
      const confirm = { refundId: pending.id, externalReference: 'DEV-1', externallyVerified: true, idempotencyKey: 'mx-1-c' }
      const done = await owner('otra-persona').confirmExternal(confirm)

      expect(done).toMatchObject({ status: 'COMPLETED', legs: [{ paymentId: expect.any(String) }, { paymentId: expect.any(String) }] })
      expect(change(sold, await books())).toMatchObject({ stock: 850, cash: -3_000_000, wallet: -5_500_000, drawer: -3_000_000 })
      const final = await books()

      expect(await owner('otra-persona').confirmExternal(confirm)).toMatchObject({ status: 'COMPLETED' })
      expect(await books()).toEqual(final)
      expect(await code(owner().request({ ...rest, reason: 'Otra', idempotencyKey: 'mx-1-d' }))).not.toBe('OK')
      const refundEntries = await select(`SELECT COUNT(*) AS n FROM ${t('journal_entries')} WHERE "sourceType"='REFUND_PAYMENT' AND "sourceId" IN (SELECT "paymentId" FROM ${t('sale_refund_legs')} WHERE "refundId"=:id)`, { id: pending.id })

      expect(Number(refundEntries[0].n)).toBe(1)
      // Cada medio sale de la misma cuenta por la que entró.
      const accounts = async (side: 'debitMinor' | 'creditMinor', ids: string): Promise<Row[]> => await select(`SELECT p."paymentKind" AS kind, l."accountId" AS account, SUM(l."${side}") AS minor FROM ${t('journal_entry_lines')} l
        JOIN ${t('sale_payments')} p ON p."id"=l."paymentId" WHERE p."id" IN (${ids}) AND l."${side}">0 GROUP BY 1, 2 ORDER BY 1`, { id: pending.id })
      const paidIn = await accounts('debitMinor', `SELECT "originalPaymentId" FROM ${t('sale_refund_legs')} WHERE "refundId"=:id`)
      const paidOut = await accounts('creditMinor', `SELECT "paymentId" FROM ${t('sale_refund_legs')} WHERE "refundId"=:id`)

      expect(paidOut.map(row => [row.kind, row.account])).toEqual(paidIn.map(row => [row.kind, row.account]))
      expect(new Set(paidOut.map(row => row.account)).size).toBe(2)
      expect(paidOut.map(row => Number(row.minor))).toEqual([2_000_000, 5_500_000])
      const accounting = await new (require('../../sales_refunds/application/read-models/get-refund-accounting').GetRefundAccounting)(new (require('../../cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(a.store)).execute('MX-1')

      expect(accounting).toMatchObject({ commercialStatus: 'FULLY_REFUNDED', verified: true, issues: [] })
      expect(checkout.saleId).toBeTruthy()
    })

    it('el detalle de ventas y las devoluciones recientes nombran todos los medios, y el filtro la encuentra por cualquiera', async () => {
      const { ReportDataService } = require('../../reports/infrastructure/data/report-data.service')
      const { SequelizeSalesFactsRepository } = require('../../sales/infrastructure/repositories/sequelize-sales-facts.repository')
      const { SequelizeCashRepository } = require('../../cash_management/infrastructure/repositories/sequelize-cash.repository')
      const [from, to] = [-1, 1].map(days => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10))
      const detail = async (filters: Row = {}): Promise<unknown[]> => (await new ReportDataService(require('@shared/utils/tenant.utils').getTenantName(STORE)).build('sales.detail', from, to, 'America/Bogota', filters)).rows
        .filter((row: Row) => row.code === 'MX-1').map((row: Row) => [row.kind, row.total, row.paymentMethod]).sort()
      const both = expect.stringMatching(/^Efectivo \+ Nequi/)
      const all = [['Devolución', -10_000, 'Efectivo'], ['Devolución', -75_000, both], ['Venta', 85_000, both]]

      expect(await detail()).toEqual(all)
      expect(await detail({ paymentMethod: [a.cash] })).toEqual(all)
      expect(await detail({ paymentMethod: [a.wallet] })).toEqual(all.slice(1))
      const recent = (await new SequelizeSalesFactsRepository(STORE, new SequelizeCashRepository(STORE)).recentRefunds(50, 'MX-1')) as Row[]

      expect(recent.map(row => [row.amountMinor, row.methodKind, row.methodName]).sort()).toEqual([[1_000_000n, 'CASH', 'Efectivo'], [7_500_000n, 'MIXED', both]])
    })

    it('retirar la devolución pendiente no mueve nada y deja repetirla', async () => {
      await sellMixed('MX-2')
      const before = await books()
      const pending = await owner().request({ saleReference: 'MX-2', scope: 'FULL_REMAINING', cashSessionId: a.sessionId, reason: 'Todo', idempotencyKey: 'mx-2-a' })

      expect(await owner().cancel({ refundId: pending.id, reason: 'El cliente se arrepintió', idempotencyKey: 'mx-2-b' })).toMatchObject({ status: 'CANCELLED' })
      expect(await books()).toEqual(before)
      expect(await owner().request({ saleReference: 'MX-2', scope: 'FULL_REMAINING', cashSessionId: a.sessionId, reason: 'Todo', idempotencyKey: 'mx-2-c' })).toMatchObject({ amountMinor: '8500000' })
    })

    it('cancelar una venta mixta devuelve todo, y Nequi solo acredita su parte', async () => {
      await sellMixed('MX-3')
      const before = await books()
      const cancel = (id: string) => require('../../sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory({ id, storeId: a.store })
      const view = await cancel(a.operator).request({ saleReference: 'MX-3', reason: 'Error', idempotencyKey: 'mx-3-a', disposition: 'RESTOCK', cashSessionId: a.sessionId, expectedCashMinor: '3000000' })

      expect(view).toMatchObject({ cancellationStatus: 'PENDING_EXTERNAL', originalCollectedMinor: '8500000' })
      expect(await books()).toEqual(before)
      const [refund] = await owner().list('MX-3')
      const confirmed = await cancel('otra-persona').confirmExternal({ refundId: refund.id, externalReference: 'DEV-3', externallyVerified: true, idempotencyKey: 'mx-3-b' })

      expect(confirmed).toMatchObject({ operationPhase: 'OPERATOR_CONFIRMED', commercialStatus: 'FULLY_REFUNDED', issues: ['PROVIDER_SETTLEMENT_UNVERIFIED'] })
      expect(change(before, await books())).toMatchObject({ stock: 850, cash: -3_000_000, wallet: -5_500_000, drawer: -3_000_000 })
      const settle = (settledAmountMinor: string) => cancel('tercera-persona').verifyProviderSettlement({ operationId: confirmed.operationId, providerReference: 'EXT-3', settledAmountMinor, settledAt: new Date().toISOString() })

      expect(await code(settle('8500000'))).not.toBe('OK')
      expect(await settle('5500000')).toMatchObject({ cancellationStatus: 'FINANCIALLY_CANCELLED', providerVerified: true })
    })

    it('con una cortesía, lo que queda por devolver vale cero y aun así vuelve al inventario', async () => {
      const before = await books()
      const command = sale('MX-4', 850, a, 30_000)
      const opened = await call('startWalletCheckout', { sale: { ...command, input: [...command.input, { ...command.input[0], refCodePid: 'R-MX-4-free', cantProducts: 2, free: true }] } })

      nequi.pay(opened.attempt.qrValue)
      expect(await refresh(opened.id)).toMatchObject({ status: 'COMPLETED' })
      const lines = (await owner().preview('MX-4')).lines as Row[]
      const paid = lines.find(item => Number(item.soldQuantity ?? item.quantity) === 850)!
      const first = await owner().request({ saleReference: 'MX-4', scope: 'SELECTED', items: [{ shoppingCartId: paid.shoppingCartId, quantity: 850, disposition: 'RESTOCK' }], cashSessionId: a.sessionId, reason: 'Pagado', idempotencyKey: 'mx-4-a' })

      await owner('otra-persona').confirmExternal({ refundId: first.id, externalReference: 'DEV-4', externallyVerified: true, idempotencyKey: 'mx-4-b' })
      // El efectivo ya volvió: ni la devolución ni la cancelación piden una caja que no entrega nada.
      expect(await owner().preview('MX-4')).toMatchObject({ paymentKind: 'DIGITAL_WALLET' })
      const cancel = (id: string) => require('../../sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory({ id, storeId: a.store })

      expect(await cancel(a.operator).request({ saleReference: 'MX-4', reason: 'Resto', idempotencyKey: 'mx-4-c', disposition: 'RESTOCK' })).toMatchObject({ cancellationStatus: 'PENDING_EXTERNAL' })
      const last = (await owner().list('MX-4')).find((refund: Row) => refund.id !== first.id)

      expect(last).toMatchObject({ amountMinor: '0', cashSessionId: null, legs: [{ paymentKind: 'DIGITAL_WALLET', amountMinor: '0', settlementMinor: '0' }] })
      await cancel('otra-persona').confirmExternal({ refundId: last.id, externalReference: null, externallyVerified: true, idempotencyKey: 'mx-4-d' })
      expect(change(before, await books())).toMatchObject({ stock: 0, cash: 0, wallet: 0, drawer: 0 })
    })

    it('la caja que entrega el efectivo se comprueba al pedir la devolución, y no se cierra mientras está pendiente', async () => {
      await sellMixed('MX-5')
      const before = await books()
      const all = { saleReference: 'MX-5', scope: 'FULL_REMAINING', cashSessionId: a.sessionId, reason: 'Todo' }

      expect(await owner('otra-persona').request({ ...all, idempotencyKey: 'mx-5-a' }).then(() => 'OK', (error: Row) => error.code)).toBe('REFUND_CASH_OPERATOR')
      const pending = await owner().request({ ...all, idempotencyKey: 'mx-5-b' })
      const { operations } = lazy().cash(a)
      const { version } = await operations.getSession(a.sessionId)

      expect(await operations.begin(a.sessionId, version).then(() => 'OK', (error: Row) => error.code)).toBe('REFUND_CASH_PENDING')
      expect((await operations.getSession(a.sessionId)).status).toBe('OPEN')
      await owner().cancel({ refundId: pending.id, reason: 'No era', idempotencyKey: 'mx-5-c' })
      expect(await books()).toEqual(before)
    })

    it('cancelar cuando el efectivo ya volvió no pide caja', async () => {
      await sellMixed('MX-6')
      await owner().request({ saleReference: 'MX-6', scope: 'SELECTED', items: [{ shoppingCartId: await line('MX-6'), quantity: 300, disposition: 'RESTOCK' }], cashSessionId: a.sessionId, reason: 'Parcial', idempotencyKey: 'mx-6-a' })
      const cancel = require('../../sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory({ id: a.operator, storeId: a.store })

      expect(await cancel.get('MX-6')).toMatchObject({ paymentKind: 'DIGITAL_WALLET', canRequest: true })
      expect(await cancel.request({ saleReference: 'MX-6', reason: 'Error', idempotencyKey: 'mx-6-b', disposition: 'RESTOCK' })).toMatchObject({ cancellationStatus: 'PENDING_EXTERNAL' })
    })

    it('la integridad contable ve un tramo que falta en el asiento de su devolución', async () => {
      const orphans = async (): Promise<string[]> => {
        const report = await require('../../accounting/infrastructure/accounting-integrity').runAccountingDiagnostics(sandbox.db.connect(), { schema: require('@shared/utils/tenant.utils').getTenantName(STORE), idStore: STORE })

        return JSON.stringify(report).match(/refund-(leg|payment):[\w-]+/g) ?? []
      }
      const [leg] = await select(`SELECT "id", "paymentId" FROM ${t('sale_refund_legs')} WHERE "position">0 AND "paymentId" IS NOT NULL LIMIT 1`)
      const [other] = await select(`SELECT p."id" FROM ${t('sale_payments')} p WHERE p."direction"='REFUND' AND p."amountAppliedMinor">0 AND NOT EXISTS (SELECT 1 FROM ${t('sale_refund_legs')} g WHERE g."paymentId"=p."id" AND g."position">0) LIMIT 1`)

      expect(await orphans()).toEqual([])
      // El pago de otro asiento propio en el lugar de un tramo: ni lo menciona el de su devolución ni debería tener uno.
      await exec(`UPDATE ${t('sale_refund_legs')} SET "paymentId"=NULL WHERE "paymentId"='${other.id}'`)
      await exec(`UPDATE ${t('sale_refund_legs')} SET "paymentId"='${other.id}' WHERE "id"='${leg.id}'`)
      expect(await orphans()).toContain(`refund-leg:${other.id}`)
      await exec(`UPDATE ${t('sale_refund_legs')} SET "paymentId"='${leg.paymentId}' WHERE "id"='${leg.id}'`)
      await exec(`UPDATE ${t('sale_refund_legs')} SET "paymentId"='${other.id}' WHERE "originalPaymentId"=(SELECT "originalPaymentId" FROM ${t('sale_payments')} WHERE "id"='${other.id}') AND "refundId"=(SELECT substr("idempotencyKey", 8, 36) FROM ${t('sale_payments')} WHERE "id"='${other.id}')`)
      expect(await orphans()).toEqual([])
    })

    it('el reporte por medio atribuye cada parte y la integridad contable no encuentra diferencias', async () => {
      const { financialPeriodActivity } = require('../../sales_cancellations/infrastructure/reports/financial-period')
      const report = await financialPeriodActivity({ db: sandbox.db.connect(), tenant: require('@shared/utils/tenant.utils').getTenantName(a.store), storeId: a.store, startAt: new Date(Date.now() - 86_400_000).toISOString(), endAt: new Date(Date.now() + 86_400_000).toISOString(), timezone: 'America/Bogota' })
      const total = (field: string): number => report.byPaymentMethod.reduce((sum: number, row: Row) => sum + Number(row[field]), 0)

      expect(report.byPaymentMethod.length).toBeGreaterThanOrEqual(2)
      // Ningún medio devuelve más de lo que se le atribuyó.
      expect(report.byPaymentMethod.every((row: Row) => Number(row.originalMinor) > 0 && Number(row.originalMinor) >= Number(row.refundedMinor))).toBe(true)
      expect([total('originalMinor'), total('refundedMinor')]).toEqual([Number(report.originalMerchandiseMinor), Number(report.refundsConfirmedMinor)])
      expect(await select(`SELECT p."id" FROM ${t('sale_payments')} p WHERE p."direction"='REFUND' AND p."amountAppliedMinor">0 AND NOT EXISTS (SELECT 1 FROM ${t('journal_entry_lines')} l WHERE l."paymentId"=p."id")`)).toEqual([])
    })
  })

  it('dos tiendas con el mismo valor: el pago de A no toca B, y cambiar claves no reasigna un QR abierto', async () => {
    const [mine, theirs] = [await call('startWalletCheckout', { sale: sale('W-6', 30) }), await call('startWalletCheckout', { sale: sale('W-6', 30, b) }, b)]
    const beforeB = await snapshot(b)

    await call('saveWalletAccount', { input: { payId: a.wallet, merchantCode: 'NIT_1', clientId: 'client-a2', clientSecret: 'secret-a2', apiKey: 'key-a2' } })
    nequi.pay(mine.attempt.qrValue)
    expect(await refresh(mine.id)).toMatchObject({ status: 'COMPLETED' })
    expect(nequi.calls.filter(item => item.body.qrValue === mine.attempt.qrValue).every(item => item.headers['x-api-key'] === 'key-client-a')).toBe(true)
    expect(await refresh(theirs.id, b)).toMatchObject({ status: 'OPEN', receivedMinor: '0' })
    expect(await snapshot(b)).toEqual(beforeB)
    expect(await code(call('walletCheckout', { id: mine.id }, b))).toBe('WALLET_CHECKOUT_NOT_FOUND')
    const [stored] = await select(`SELECT "sealed" FROM ${t('wallet_accounts')} WHERE "status"='ACTIVE'`)

    expect(stored.sealed).not.toContain('secret')
    expect(await code(call('saveWalletAccount', { input: { payId: a.wallet, merchantCode: 'NIT_1', clientId: 'client-a', clientSecret: 'mala', apiKey: 'x' } }))).toBe('WALLET_PROBE_FAILED')
    expect(await call('walletPaymentSetup', {})).toMatchObject({ enabled: true, clientHint: '…t-a2' })
  })

  it('sin medio de billetera, guardar la cuenta crea «Nequi» una sola vez; unas claves rechazadas no crean nada', async () => {
    const input = { merchantCode: 'NIT_2', clientId: 'client-b', clientSecret: 'secret-b', apiKey: 'key-b' }
    const own = async (): Promise<Row[]> => await select(`SELECT "payId" FROM ${t('payment_methods', b.store)} WHERE "name"='Nequi' AND "financialKind"='DIGITAL_WALLET' AND "state"='active'`)

    expect(await code(call('saveWalletAccount', { input: { ...input, clientSecret: 'mala' } }, b))).toBe('WALLET_PROBE_FAILED')
    expect(await own()).toHaveLength(0)
    await call('retireWalletAccount', {}, b)
    const first = await call('saveWalletAccount', { input }, b)

    expect((await call('saveWalletAccount', { input }, b)).payId).toBe(first.payId)
    expect(await own()).toEqual([{ payId: first.payId }])
    await call('saveWalletAccount', { input: { ...input, payId: b.wallet } }, b)
  })

  it('valor distinto, identificador reutilizado o respuesta desconocida: nunca cierra y queda incidencia', async () => {
    const before = await snapshot()
    const wrong = await call('startWalletCheckout', { sale: sale('W-7', 40) })

    nequi.pay(wrong.attempt.qrValue, { value: '3999' })
    expect(await refresh(wrong.id)).toMatchObject({ status: 'OPEN', attempt: { status: 'REVIEW' }, receipts: [{ status: 'REVIEW', amountMinor: '399900' }], outstandingMinor: '400000' })
    expect(await incidents(wrong.id)).toEqual(['AMOUNT_MISMATCH'])
    expect(await code(call('startWalletCheckout', { sale: sale('W-7', 40) }))).toBe('WALLET_REVIEW_PENDING')

    const reused = await call('startWalletCheckout', { sale: sale('W-8', 458) })
    const [{ externalId }] = await select(`SELECT "externalId" FROM ${t('wallet_receipts')} WHERE "amountMinor"=4580000`)

    nequi.pay(reused.attempt.qrValue, { trnId: externalId })
    expect(await refresh(reused.id)).toMatchObject({ status: 'OPEN', attempt: { status: 'REVIEW' }, receipts: [] })
    expect(await incidents(reused.id)).toEqual(['EXTERNAL_ID_REUSED'])

    const unknown = await call('startWalletCheckout', { sale: sale('W-9', 5) })

    nequi.fault = 'UNKNOWN_CODE'
    expect(await refresh(unknown.id)).toMatchObject({ status: 'OPEN', attempt: { status: 'PENDING', unconfirmed: true, lastCode: '99-NUEVO' } })
    nequi.fault = 'WRONG_MESSAGE'
    nequi.pay(unknown.attempt.qrValue)
    expect(await refresh(unknown.id)).toMatchObject({ status: 'OPEN', receivedMinor: '0' })
    expect(await incidents(unknown.id)).toEqual(['UNKNOWN_RESPONSE'])
    expect(await snapshot()).toEqual(before)
    // Al volver una respuesta válida se acredita y la incidencia se cierra sola.
    nequi.fault = null
    expect(await refresh(unknown.id)).toMatchObject({ status: 'COMPLETED' })
    expect(await incidents(unknown.id)).toEqual([])
  })

  it('la caja no puede dar por cobrado a mano el medio verificado ni reutilizar una referencia acreditada', async () => {
    const before = await snapshot()

    expect(await register(sale('W-10', 5))).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'WALLET_PAYMENT_UNVERIFIED' })] })
    const [{ externalId }] = await select(`SELECT "externalId" FROM ${t('wallet_receipts')} WHERE "status"='APPLIED' LIMIT 1`)
    const cash = { ...sale('W-11', 5), payId: a.cash, paymentInput: { methodId: a.cash, amountApplied: '500.00', cashTendered: '500.00', expectedChange: '0.00', idempotencyKey: 'payment:W-11', confirmed: true, authorizationReference: externalId } }

    expect(await register(cash)).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'WALLET_REFERENCE_USED' })] })
    expect(await snapshot()).toEqual(before)
    expect(await code(call('walletCheckout', { saleReference: 'W-10' }))).toBe('OK')
    expect(await call('walletCheckout', { saleReference: 'W-10' })).toBeNull()
  })

  it('soltar el QR libera la venta; si el cliente lo paga después queda en revisión y se puede reversar', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('W-12', 50) })
    const cash = { ...sale('W-12', 50), payId: a.cash, paymentInput: { methodId: a.cash, amountApplied: '5000.00', cashTendered: '5000.00', expectedChange: '0.00', idempotencyKey: 'payment:W-12', confirmed: true } }

    expect(await register(cash)).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'WALLET_CHECKOUT_OPEN' })] })
    expect(await call('releaseWalletCheckout', { id: opened.id })).toMatchObject({ status: 'CANCELLED', attempt: { status: 'RELEASED', qrValue: null } })
    expect(await register(cash)).toMatchObject({ success: true })
    const sold = await snapshot()

    nequi.pay(opened.attempt.qrValue)
    await due()
    await lazy().worker.runWallet(STORE)
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ status: 'CANCELLED', attempt: { status: 'REVIEW' }, receipts: [{ status: 'REVIEW' }] })
    expect(await incidents(opened.id)).toEqual(['LATE_PAYMENT'])
    expect(await snapshot()).toEqual(sold)
    expect(await call('requestWalletReversal', { attemptId: opened.attempt.id, phone: '3001234567' })).toMatchObject({ attempt: { status: 'REVERSED' }, receipts: [{ status: 'REVERSED' }] })
    expect(await incidents(opened.id)).toEqual([])
    const [row] = await select(`SELECT "sealedPhone" FROM ${t('wallet_attempts')} WHERE "id"=:id`, { id: opened.attempt.id })

    expect(row.sealedPhone).toBeNull()
  })

  it('soltar comprueba primero: si el cliente ya pagó, la venta se registra', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('W-13', 5) })

    nequi.pay(opened.attempt.qrValue)
    expect(await call('releaseWalletCheckout', { id: opened.id })).toMatchObject({ status: 'COMPLETED' })
  })

  it('rechazo confirmado: no acredita y permite otro QR', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('W-14', 5) })

    nequi.payments.get(opened.attempt.qrValue)!.cancelled = true
    expect(await refresh(opened.id)).toMatchObject({ status: 'OPEN', receivedMinor: '0', attempt: { status: 'CANCELLED' } })
    expect((await call('startWalletCheckout', { sale: sale('W-14', 5) })).attempts.map((item: Row) => item.status)).toEqual(['CANCELLED', 'PENDING'])
  })

  it('sin confirmación: exige reverso, sobrevive sin red y no se da por hecho sin respuesta', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('W-15', 5) })
    const id = opened.attempt.id

    nequi.fault = 'HTTP_500'
    for (let i = 0; i < 4; i++) await refresh(opened.id)
    expect((await call('walletCheckout', { id: opened.id })).attempt).toMatchObject({ status: 'PENDING', unconfirmed: true })
    expect(await code(call('releaseWalletCheckout', { id: opened.id }))).toBe('WALLET_UNCONFIRMED')
    await sandbox.db.connect().query(`UPDATE ${t('wallet_attempts')} SET "failingSinceMs"=0 WHERE "id"=:id`, { replacements: { id } })
    expect((await refresh(opened.id)).attempt.status).toBe('REVERSAL_REQUIRED')
    expect(await incidents(opened.id)).toEqual(['UNCONFIRMED'])

    nequi.fault = 'NO_NETWORK'
    expect((await call('requestWalletReversal', { attemptId: id, phone: '3001234567' })).attempt.status).toBe('REVERSING')
    const sent = nequi.count('reverseTransaction')

    nequi.fault = 'TIMEOUT'
    await due(); await lazy().worker.runWallet(STORE)
    await due(); await lazy().worker.runWallet(STORE)
    // Pudo ejecutarse: una sola solicitud, sin repetirla, y nunca mostrado como completado.
    expect(nequi.count('reverseTransaction')).toBe(sent + 1)
    expect((await call('walletCheckout', { id: opened.id })).attempt.status).toBe('REVERSING')
    expect(await incidents(opened.id)).toEqual(expect.arrayContaining(['REVERSAL_UNCONFIRMED']))
    nequi.fault = null
    nequi.pay(opened.attempt.qrValue)
    expect(await refresh(opened.id)).toMatchObject({ status: 'OPEN', receivedMinor: '0', attempt: { status: 'REVERSING' } })
    expect((await call('requestWalletReversal', { attemptId: id, phone: '3001234567' })).attempt.status).toBe('REVERSED')
  })

  it('el dinero entró y la venta no se pudo registrar: se conserva, se avisa y se registra al corregirlo', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('W-16', 5) })
    const before = await snapshot()
    const setStock = async (stock: number): Promise<void> => { await sandbox.db.models.Product.schema(sandbox.db.tenant).update({ stock }, { where: { pId: a.product } }) }

    await setStock(2)
    nequi.pay(opened.attempt.qrValue)
    expect(await refresh(opened.id)).toMatchObject({ status: 'OPEN', outstandingMinor: '0', receipts: [{ status: 'HELD' }], problem: expect.stringContaining('Unidad') })
    expect(await incidents(opened.id)).toEqual(['SETTLE_FAILED'])
    await setStock(before.stock)
    expect(await call('retryWalletSettlement', { id: opened.id, cashSessionId: a.sessionId })).toMatchObject({ status: 'COMPLETED', problem: null })
    expect(await incidents(opened.id)).toEqual([])
    expect(await snapshot()).toMatchObject({ sales: before.sales + 1, wallet: before.wallet + 50_000, stock: before.stock - 5 })
  })

  it('un intento de otro ambiente no afecta ventas de este equipo', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('W-17', 5) })
    const before = await snapshot()

    nequi.pay(opened.attempt.qrValue)
    Object.assign(process.env, { POS_NEQUI_ENVIRONMENT: 'PRODUCTION', POS_NEQUI_ALLOW_PRODUCTION: 'true' })
    try {
      expect(await code(call('startWalletCheckout', { sale: sale('W-18', 5) }))).toBe('WALLET_ENVIRONMENT_MISMATCH')
      expect(await refresh(opened.id)).toMatchObject({ status: 'OPEN', receivedMinor: '0' })
      expect(await incidents(opened.id)).toEqual(['ENVIRONMENT_MISMATCH'])
      expect(await snapshot()).toEqual(before)
    } finally { process.env.POS_NEQUI_ENVIRONMENT = 'QA'; delete process.env.POS_NEQUI_ALLOW_PRODUCTION }
    expect(await refresh(opened.id)).toMatchObject({ status: 'COMPLETED' })
  })

  it('una venta que no se puede registrar no genera QR', async () => {
    const generated = nequi.count('generateCodeQR')
    const altered = sale('W-19', 5)

    altered.paymentInput.amountApplied = '1.00'
    expect(await code(call('startWalletCheckout', { sale: altered }))).toBe('WALLET_SALE_REJECTED')
    expect(await code(call('startWalletCheckout', { sale: sale('W-1', 458, { ...a, operator: 'otro' }) }, { ...a, operator: 'otro' }))).toBe('WALLET_CHECKOUT_CHANGED')
    expect(nequi.count('generateCodeQR')).toBe(generated)
  })
  // ---------------------------------------------------------------- Cajeros, dinero sin venta y reversos

  const exec = async (sql: string, replacements: Row = {}): Promise<void> => { await sandbox.db.connect().query(sql, { replacements }) }
  const setStock = async (stock: number): Promise<void> => { await sandbox.db.models.Product.schema(sandbox.db.tenant).update({ stock }, { where: { pId: a.product } }) }
  const cashSale = (ref: string, units: number): Row => ({ ...sale(ref, units), payId: a.cash, paymentInput: { methodId: a.cash, amountApplied: (units * 100).toFixed(2), cashTendered: (units * 100).toFixed(2), expectedChange: '0.00', idempotencyKey: `payment:${ref}`, confirmed: true } })
  const reverse = async (attemptId: string): Promise<any> => await call('requestWalletReversal', { attemptId, phone: '3001234567' })
  const incidentId = async (checkoutId: string, kind: string): Promise<string> => (await call('walletIncidents', { limit: 100 })).find((row: Row) => row.checkoutId === checkoutId && row.kind === kind)?.id
  const resolve = async (checkoutId: string, kind: string): Promise<string> => await code(call('resolveWalletIncident', { id: await incidentId(checkoutId, kind), resolution: 'Revisado en la cuenta' }))
  /** Un QR cuyo estado Nequi dejó de confirmar. */
  const unsure = async (ref: string): Promise<any> => {
    const opened = await call('startWalletCheckout', { sale: sale(ref, 5) })

    nequi.fault = 'HTTP_500'
    for (let i = 0; i < 4; i++) await refresh(opened.id)
    await exec(`UPDATE ${t('wallet_attempts')} SET "failingSinceMs"=0 WHERE "id"=:id`, { id: opened.attempt.id })
    expect((await refresh(opened.id)).attempt.status).toBe('REVERSAL_REQUIRED')
    nequi.fault = null

    return opened
  }
  /** Pagado del todo y sin existencias para registrar la venta. */
  const paidWithoutSale = async (ref: string): Promise<any> => {
    const { stock } = await snapshot()
    const opened = await call('startWalletCheckout', { sale: sale(ref, 5) })

    await setStock(2)
    nequi.pay(opened.attempt.qrValue)
    expect(await refresh(opened.id)).toMatchObject({ status: 'OPEN', outstandingMinor: '0' })
    await setStock(stock)

    return opened
  }
  const seller = (operator = cashier.id): Shop => ({ ...a, operator, can: { orders: ['create'] } })

  it('un cajero sin permisos sigue viendo el cobro que abrió aunque otra persona registre la venta', async () => {
    const services = lazy().cash({ ...a, operator: 'supervisor' })
    const drawer = await services.operations.saveRegister({ code: 'CAJA-2', name: 'Caja 2', defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })
    const { id: sessionId } = await services.operations.open({ registerId: drawer.id, details: [{ denominationMinor: '5000000', quantity: 1 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-supervisor', selectedPaymentMethodIds: [a.cash, a.wallet] })
    const supervisor: Shop = { ...a, operator: 'supervisor', sessionId, can: { orders: ['create'], finance: ['read', 'create'] } }
    const { stock } = await snapshot()
    const mine = await call('startWalletCheckout', { sale: sale('X-1', 5) }, seller())
    const theirs = await call('startWalletCheckout', { sale: sale('X-2', 5, supervisor) }, supervisor)
    const pending = async (shop: Shop, limit: number): Promise<string[]> => (await call('walletPendingCheckouts', { limit }, shop)).map((row: Row) => row.id)

    await exec(`UPDATE ${t('wallet_checkouts')} SET "createdAtMs"="createdAtMs"+60000 WHERE "id"=:id`, { id: theirs.id })
    // El cupo se reparte entre los propios: uno ajeno más nuevo no lo consume.
    expect(await pending(supervisor, 1)).toEqual([theirs.id])
    expect(await pending(seller(), 1)).not.toContain(theirs.id)
    expect((await pending(seller(), 1))).toHaveLength(1)
    expect(await pending(seller(), 100)).toContain(mine.id)
    expect(await pending(seller('otro'), 100)).toEqual([])
    expect(await code(call('walletCheckout', { id: mine.id }, seller('otro')))).toBe('WALLET_CHECKOUT_NOT_FOUND')
    expect(await code(call('releaseWalletCheckout', { id: mine.id }, seller('otro')))).toBe('WALLET_CHECKOUT_NOT_FOUND')

    await setStock(2)
    nequi.pay(mine.attempt.qrValue)
    await due()
    expect(await call('refreshWalletCheckout', { id: mine.id }, seller())).toMatchObject({ status: 'OPEN', outstandingMinor: '0' })
    await setStock(stock)
    expect(await call('retryWalletSettlement', { id: mine.id, cashSessionId: sessionId }, supervisor)).toMatchObject({ status: 'COMPLETED' })
    expect(await call('walletCheckout', { id: mine.id }, seller())).toMatchObject({ status: 'COMPLETED', saleId: expect.any(String) })
    expect(await call('startWalletCheckout', { sale: sale('X-1', 5) }, seller())).toMatchObject({ id: mine.id, status: 'COMPLETED' })
    const [row] = await select(`SELECT "openedBy", "operatorId", "command", "operator" FROM ${t('wallet_checkouts')} WHERE "id"=:id`, { id: mine.id })

    expect(row).toEqual({ openedBy: cashier.id, operatorId: 'supervisor', command: '{}', operator: '{}' })
    expect(await call('releaseWalletCheckout', { id: theirs.id }, supervisor)).toMatchObject({ status: 'CANCELLED' })
  })

  it('un cajero no aprueba reversos, incidencias ni ve la bandeja', async () => {
    expect(await code(call('requestWalletReversal', { attemptId: 'x', phone: '3001234567' }, seller()))).toBe('FORBIDDEN')
    expect(await code(call('resolveWalletIncident', { id: 'x', resolution: 'Listo todo' }, seller()))).toBe('FORBIDDEN')
    expect(await code(call('walletIncidents', {}, seller()))).toBe('FORBIDDEN')
    expect(await code(call('saveWalletAccount', { input: {} }, seller()))).toBe('FORBIDDEN')
  })

  it('pagado y sin venta posible: solo quien aprueba lo suelta, con motivo; el reverso confirmado cierra el cobro', async () => {
    const opened = await paidWithoutSale('X-3')
    const before = await snapshot()

    expect(await code(reverse(opened.attempt.id))).toBe('WALLET_APPLIED')
    expect(await call('releaseWalletCheckout', { id: opened.id, reason: 'El cliente se fue' }, seller())).toMatchObject({ status: 'OPEN', receipts: [{ status: 'HELD' }] })
    expect(await call('releaseWalletCheckout', { id: opened.id })).toMatchObject({ status: 'OPEN', receipts: [{ status: 'HELD' }] })
    expect(await call('releaseWalletCheckout', { id: opened.id, reason: 'El cliente se fue' })).toMatchObject({ status: 'REVIEW', saleId: null, receipts: [{ status: 'REVIEW' }], attempt: { status: 'APPROVED' } })
    expect(await incidents(opened.id)).toEqual(['PARTIAL_FUNDS'])
    // Mientras el dinero siga sin resolver, la venta no se cobra por otra vía ni se registra sola.
    expect(await register(cashSale('X-3', 5))).toMatchObject({ success: false, errors: [expect.objectContaining({ type: 'WALLET_CHECKOUT_OPEN' })] })
    await due(); await lazy().worker.runWallet(STORE)
    expect(await snapshot()).toEqual(before)

    expect(await reverse(opened.attempt.id)).toMatchObject({ status: 'CANCELLED', attempt: { status: 'REVERSED' }, receipts: [{ status: 'REVERSED', amountMinor: '50000' }] })
    expect(await incidents(opened.id)).toEqual([])
    expect(await register(cashSale('X-3', 5))).toMatchObject({ success: true })
  })

  it('soltar un cobro pagado que sí se puede registrar lo registra, y uno registrado no se reversa por aquí', async () => {
    const opened = await paidWithoutSale('X-4')

    await exec(`UPDATE ${t('wallet_checkouts')} SET "settleFailures"=0 WHERE "id"=:id`, { id: opened.id })
    expect(await call('releaseWalletCheckout', { id: opened.id, reason: 'El cliente se fue' })).toMatchObject({ status: 'COMPLETED' })
    expect(await incidents(opened.id)).toEqual([])
    const sent = nequi.count('reverseTransaction')

    expect(await code(reverse(opened.attempt.id))).toBe('WALLET_APPLIED')
    expect(nequi.count('reverseTransaction')).toBe(sent)
  })

  it('soltar y registrar a la vez: o hay venta o hay dinero por devolver, nunca los dos', async () => {
    const opened = await paidWithoutSale('X-5')
    const before = await snapshot()
    const { service } = lazy().factory.walletContext(STORE)

    await Promise.allSettled([service.settle(opened.id), service.release(opened.id, cashier.id, { reason: 'El cliente se fue' })])
    const after = await call('walletCheckout', { id: opened.id })
    const sold = (await snapshot()).sales - before.sales

    expect([[1, 'COMPLETED', 'APPLIED'], [0, 'REVIEW', 'REVIEW']]).toContainEqual([sold, after.status, after.receipts[0].status])
    if (!sold) expect(await reverse(opened.attempt.id)).toMatchObject({ status: 'CANCELLED' })
  })

  it('la venta ya se pagó por otra vía: el dinero queda en revisión y se reversa', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('X-6', 5) })

    await exec(`UPDATE ${t('wallet_checkouts')} SET "status"='CANCELLED' WHERE "id"=:id`, { id: opened.id })
    expect(await register(cashSale('X-6', 5))).toMatchObject({ success: true })
    await exec(`UPDATE ${t('wallet_checkouts')} SET "status"='OPEN' WHERE "id"=:id`, { id: opened.id })
    const before = await snapshot()

    nequi.pay(opened.attempt.qrValue)
    expect(await refresh(opened.id)).toMatchObject({ status: 'REVIEW', saleId: null, receipts: [{ status: 'REVIEW' }], problem: expect.stringContaining('otra vía') })
    expect(await incidents(opened.id)).toEqual(['SALE_ALREADY_PAID'])
    expect(await reverse(opened.attempt.id)).toMatchObject({ status: 'CANCELLED', receipts: [{ status: 'REVERSED' }] })
    expect(await incidents(opened.id)).toEqual([])
    expect(await snapshot()).toEqual(before)
  })

  it('un abono soltado queda en revisión; resolverlo a mano cierra el cobro sin acreditar', async () => {
    const before = await snapshot()
    const opened = await call('startWalletCheckout', { sale: sale('X-7', 5), amount: '200' })

    nequi.pay(opened.attempt.qrValue)
    await refresh(opened.id)
    // Con dinero recibido, el carrito no puede cambiar bajo el cobro.
    expect(await code(call('startWalletCheckout', { sale: sale('X-7', 6) }))).toBe('WALLET_CHECKOUT_CHANGED')
    expect(await call('releaseWalletCheckout', { id: opened.id })).toMatchObject({ status: 'REVIEW', receipts: [{ status: 'REVIEW' }] })
    expect(await incidents(opened.id)).toEqual(['PARTIAL_FUNDS'])
    expect(await resolve(opened.id, 'PARTIAL_FUNDS')).toBe('OK')
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ status: 'CANCELLED', receipts: [{ status: 'RESOLVED' }] })
    expect(await code(reverse(opened.attempt.id))).toBe('WALLET_APPLIED')
    expect(await snapshot()).toEqual(before)
  })

  it('el carrito cambió: con un QR vivo se rechaza; con el QR cancelado se abre otro cobro', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('X-8', 5) })

    expect(await code(call('startWalletCheckout', { sale: sale('X-8', 6) }))).toBe('WALLET_CHECKOUT_CHANGED')
    nequi.payments.get(opened.attempt.qrValue)!.cancelled = true
    await refresh(opened.id)
    const next = await call('startWalletCheckout', { sale: sale('X-8', 6) })

    expect(next).toMatchObject({ status: 'OPEN', outstandingMinor: '60000' })
    expect(next.id).not.toBe(opened.id)
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ status: 'CANCELLED' })
  })

  it('cuatro fallos no bastan para dar un pago por incierto; el quinto sí', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('X-9', 5) })

    nequi.fault = 'HTTP_500'
    await refresh(opened.id)
    await exec(`UPDATE ${t('wallet_attempts')} SET "failingSinceMs"=0 WHERE "id"=:id`, { id: opened.attempt.id })
    for (let i = 0; i < 3; i++) expect((await refresh(opened.id)).attempt.status).toBe('PENDING')
    expect((await refresh(opened.id)).attempt.status).toBe('REVERSAL_REQUIRED')
    expect(await resolve(opened.id, 'UNCONFIRMED')).toBe('WALLET_UNCONFIRMED')
  })

  it('pedir el reverso de un QR que nadie pagó no lo envía: se suelta y se vigila', async () => {
    const opened = await unsure('X-10')
    const sent = nequi.count('reverseTransaction')

    expect(await reverse(opened.attempt.id)).toMatchObject({ status: 'OPEN', attempt: { status: 'RELEASED' }, receipts: [] })
    expect(nequi.count('reverseTransaction')).toBe(sent)
    expect(await incidents(opened.id)).toEqual([])
    nequi.pay(opened.attempt.qrValue)
    expect(await refresh(opened.id)).toMatchObject({ status: 'OPEN', receivedMinor: '0', attempt: { status: 'REVIEW' }, receipts: [{ status: 'REVIEW' }] })
    expect(await incidents(opened.id)).toEqual(['LATE_PAYMENT'])
  })

  it('reverso rechazado de un pago hecho: queda su recibo, se sigue consultando y termina con lo que diga Nequi', async () => {
    const opened = await unsure('X-11')
    const before = await snapshot()

    nequi.pay(opened.attempt.qrValue)
    nequi.fault = 'REJECTS_REVERSE'
    expect(await reverse(opened.attempt.id)).toMatchObject({ status: 'OPEN', receivedMinor: '0', attempt: { status: 'REVIEW', lastCode: '20-08A' }, receipts: [{ status: 'REVIEW', amountMinor: '50000' }] })
    expect((await incidents(opened.id)).sort()).toEqual(['PAID_WHILE_REVERSING', 'REVERSAL_REJECTED'])
    expect(await refresh(opened.id)).toMatchObject({ receivedMinor: '0', attempt: { status: 'REVIEW' }, receipts: [{ status: 'REVIEW' }] })
    nequi.payments.get(opened.attempt.qrValue)!.cancelled = true
    expect(await refresh(opened.id)).toMatchObject({ attempt: { status: 'CANCELLED' }, receipts: [{ status: 'REVERSED' }] })
    expect(await incidents(opened.id)).toEqual([])
    expect(await snapshot()).toEqual(before)
  })

  it('reverso rechazado sin saber si pagó: resolverlo lo deja vigilado y un pago posterior aparece', async () => {
    const opened = await unsure('X-12')

    nequi.fault = 'BLIND_REJECTS'
    expect(await reverse(opened.attempt.id)).toMatchObject({ attempt: { status: 'REVIEW' }, receipts: [] })
    expect(await incidents(opened.id)).toEqual(['REVERSAL_REJECTED'])
    expect(await resolve(opened.id, 'REVERSAL_REJECTED')).toBe('OK')
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ attempt: { status: 'RELEASED' } })
    nequi.fault = null
    nequi.pay(opened.attempt.qrValue)
    expect(await refresh(opened.id)).toMatchObject({ receivedMinor: '0', attempt: { status: 'REVIEW' }, receipts: [{ status: 'REVIEW' }] })
    expect(await resolve(opened.id, 'LATE_PAYMENT')).toBe('OK')
    // Aquí el pago sí se confirmó: la persona responde por él y no se vuelve a consultar.
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ attempt: { status: 'FAILED' }, receipts: [{ status: 'RESOLVED' }] })
  })

  it('dos reversos nunca viajan a la vez; el segundo espera la respuesta o el plazo', async () => {
    const opened = await unsure('X-13')
    const sent = nequi.count('reverseTransaction')
    let during = ''

    nequi.pay(opened.attempt.qrValue)
    nequi.fault = 'LOSES_REVERSE'
    nequi.beforeReverse = async () => { nequi.beforeReverse = null; during = await code(reverse(opened.attempt.id)) }
    expect((await reverse(opened.attempt.id)).attempt.status).toBe('REVERSING')
    expect(during).toBe('WALLET_REVERSING')
    expect(nequi.count('reverseTransaction')).toBe(sent + 1)
    expect((await incidents(opened.id)).sort()).toEqual(['PAID_WHILE_REVERSING', 'REVERSAL_UNCONFIRMED'])

    // Con la duda declarada se puede repetir; mientras ese segundo envío viaja, un tercero no.
    nequi.beforeReverse = async () => { nequi.beforeReverse = null; during = await code(reverse(opened.attempt.id)); nequi.fault = null }
    during = ''
    await reverse(opened.attempt.id)
    expect(during).toBe('WALLET_REVERSING')
    expect(nequi.count('reverseTransaction')).toBe(sent + 2)
  })

  it('el equipo murió con el reverso enviado: se avisa sin repetirlo y se decide con la última incidencia de dinero', async () => {
    const opened = await unsure('X-14')
    const sent = nequi.count('reverseTransaction')

    nequi.pay(opened.attempt.qrValue)
    await exec(`UPDATE ${t('wallet_attempts')} SET "status"='REVERSING', "reversalSentAtMs"=:at WHERE "id"=:id`, { id: opened.attempt.id, at: Date.now() - 1_000 })
    await refresh(opened.id)
    expect(await incidents(opened.id)).toEqual(expect.not.arrayContaining(['REVERSAL_UNCONFIRMED']))
    expect(await resolve(opened.id, 'PAID_WHILE_REVERSING')).toBe('WALLET_UNCONFIRMED')
    await exec(`UPDATE ${t('wallet_attempts')} SET "reversalSentAtMs"=1 WHERE "id"=:id`, { id: opened.attempt.id })
    await due(); await lazy().worker.runWallet(STORE)
    await due(); await lazy().worker.runWallet(STORE)
    expect(nequi.count('reverseTransaction')).toBe(sent)
    expect((await incidents(opened.id)).sort()).toEqual(['PAID_WHILE_REVERSING', 'REVERSAL_UNCONFIRMED', 'UNCONFIRMED'])

    expect(await resolve(opened.id, 'REVERSAL_UNCONFIRMED')).toBe('OK')
    expect(await resolve(opened.id, 'UNCONFIRMED')).toBe('OK')
    await due(); await lazy().worker.runWallet(STORE)
    expect(await incidents(opened.id)).toEqual(['PAID_WHILE_REVERSING'])
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ attempt: { status: 'REVERSING' }, receipts: [{ status: 'REVIEW' }] })
    expect(await resolve(opened.id, 'PAID_WHILE_REVERSING')).toBe('OK')
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ attempt: { status: 'FAILED' }, receipts: [{ status: 'RESOLVED' }] })
  })

  it('el reverso de un pago con otro importe devuelve lo que se recibió, no lo que se pidió', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('X-15', 5) })

    nequi.fault = 'UNKNOWN_CODE'
    await refresh(opened.id); await refresh(opened.id)
    expect(await incidents(opened.id)).toEqual(['UNKNOWN_RESPONSE'])
    nequi.fault = null
    nequi.pay(opened.attempt.qrValue, { value: '499.5' })
    await refresh(opened.id)
    // La duda anterior se cierra al llegar la evidencia, aunque no cuadre.
    expect(await incidents(opened.id)).toEqual(['AMOUNT_MISMATCH'])
    expect(await reverse(opened.attempt.id)).toMatchObject({ attempt: { status: 'REVERSED' }, receipts: [{ status: 'REVERSED', amountMinor: '49950' }] })
    expect(nequi.calls.filter(item => item.operation === 'reverseTransaction').at(-1)?.body.value).toBe('499.50')
  })

  it('un código desconocido ya revisado no reabre la incidencia, y cerrarla no toca el pago', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('X-16', 5) })

    nequi.fault = 'UNKNOWN_CODE'
    await refresh(opened.id)
    expect(await code(call('resolveWalletIncident', { id: await incidentId(opened.id, 'UNKNOWN_RESPONSE'), resolution: 'ok' }))).toBe('WALLET_RESOLUTION_REQUIRED')
    expect(await resolve(opened.id, 'UNKNOWN_RESPONSE')).toBe('OK')
    expect(await code(call('resolveWalletIncident', { id: 'no-existe', resolution: 'Revisado' }))).toBe('WALLET_INCIDENT_NOT_FOUND')
    expect((await refresh(opened.id)).attempt.status).toBe('PENDING')
    expect(await incidents(opened.id)).toEqual([])
    nequi.fault = null
    nequi.pay(opened.attempt.qrValue)
    expect(await refresh(opened.id)).toMatchObject({ status: 'COMPLETED' })
  })

  it('una venta por registrar solo se resuelve registrándola', async () => {
    const opened = await paidWithoutSale('X-17')

    expect(await resolve(opened.id, 'SETTLE_FAILED')).toBe('WALLET_NOT_READY')
    expect(await call('retryWalletSettlement', { id: opened.id, cashSessionId: a.sessionId })).toMatchObject({ status: 'COMPLETED' })
  })

  it('un QR abierto sobrevive a la rotación de claves del mismo comercio, y nunca se consulta con otro comercio', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('X-18', 5, b) }, b)
    const input = { payId: null, clientId: 'client-b2', clientSecret: 'secret-b2', apiKey: 'key-b2' }

    // Renovar las claves sin elegir medio conserva el que ya usaba la cuenta.
    expect(await call('saveWalletAccount', { input: { ...input, merchantCode: 'NIT_9' } }, b)).toMatchObject({ payId: b.wallet })
    nequi.revoke('client-b')
    nequi.pay(opened.attempt.qrValue)
    expect(await refresh(opened.id, b)).toMatchObject({ status: 'OPEN', attempt: { status: 'PENDING', unconfirmed: true } })
    expect(nequi.calls.some(item => item.body.qrValue === opened.attempt.qrValue && item.headers['x-api-key'] === 'key-b2')).toBe(false)
    await call('saveWalletAccount', { input: { ...input, merchantCode: 'NIT_2' } }, b)
    expect(await refresh(opened.id, b)).toMatchObject({ status: 'COMPLETED' })
  })

  it('sin plan no hay QR para una venta nueva, tampoco con una cuenta inventada; lo ya pagado se registra', async () => {
    const { LicensingServices } = require('../../licensing/main/licensing.factory')
    const opened = await call('startWalletCheckout', { sale: sale('X-19', 5) })
    const generated = nequi.count('generateCodeQR')

    jest.spyOn(LicensingServices.license, 'gate').mockResolvedValue({ newSale: 'Activa tu plan para vender', openOrder: () => null, settleOrder: () => null })
    for (const extra of [{}, { pendingSaleId: ' ' }]) expect(await code(call('startWalletCheckout', { sale: { ...sale('X-20', 5), ...extra } }, seller()))).toBe('LICENSE_REQUIRED')
    for (const extra of [{ tableSessionId: ' ' }, { pendingSaleId: 'inventada' }]) expect(await code(call('startWalletCheckout', { sale: { ...sale('X-20', 5), ...extra } }, seller()))).toMatch(/^(LICENSE_REQUIRED|WALLET_SALE_REJECTED)$/)
    expect(nequi.count('generateCodeQR')).toBe(generated)
    nequi.pay(opened.attempt.qrValue)
    expect(await refresh(opened.id)).toMatchObject({ status: 'COMPLETED' })
  })

  it('el medio de la cuenta no se reclasifica, y sin él no se piden más QR', async () => {
    const { paymentsResolvers } = require('../../payments/interfaces/graphql/resolvers/payments.resolver')
    const classify = async (payId: string, financialKind: string): Promise<string> => await code(paymentsResolvers.Mutation.setPaymentFinancialKind(null, { payId, financialKind }, context(a)))
    const opened = await call('startWalletCheckout', { sale: sale('X-21', 5), amount: '100' })

    expect(await classify(a.wallet, 'CASH')).toBe('WALLET_METHOD_IN_USE')
    expect(await classify(a.wallet, 'DIGITAL_WALLET')).toBe('OK')
    nequi.pay(opened.attempt.qrValue)
    await refresh(opened.id)
    await exec(`UPDATE ${t('payment_methods')} SET "state"='inactive' WHERE "payId"=:id`, { id: a.wallet })
    try {
      expect(await code(call('nextWalletQr', { id: opened.id }))).toBe('WALLET_METHOD_INVALID')
      expect(await code(call('startWalletCheckout', { sale: sale('X-22', 5) }))).toBe('WALLET_METHOD_INVALID')
      expect(await call('walletCheckout', { saleReference: 'X-22' })).toBeNull()
    } finally { await exec(`UPDATE ${t('payment_methods')} SET "state"='active' WHERE "payId"=:id`, { id: a.wallet }) }
    // Con la cuenta retirada, el cobro abierto todavía lo necesita.
    const [account] = await select(`SELECT "id" FROM ${t('wallet_accounts')} WHERE "status"='ACTIVE'`)

    await call('retireWalletAccount', {})
    expect(await classify(a.wallet, 'CARD')).toBe('WALLET_METHOD_IN_USE')
    await exec(`UPDATE ${t('wallet_accounts')} SET "status"='ACTIVE' WHERE "id"=:id`, { id: account.id })
    const rest = await call('nextWalletQr', { id: opened.id })

    nequi.pay(rest.attempt.qrValue)
    expect(await refresh(opened.id)).toMatchObject({ status: 'COMPLETED' })
  })

  it('el medio propio se reconoce aunque cambie la escritura; con otra clasificación se pide corregirlo', async () => {
    const input = { merchantCode: 'NIT_2', clientId: 'client-b2', clientSecret: 'secret-b2', apiKey: 'key-b2' }
    const rename = async (name: string, kind: string): Promise<void> => { await exec(`UPDATE ${t('payment_methods', b.store)} SET "name"=:name, "financialKind"=:kind WHERE replace(lower("name"), ' ', '')='nequi'`, { name, kind }) }
    const count = async (): Promise<number> => Number((await select(`SELECT count(*) AS n FROM ${t('payment_methods', b.store)}`))[0].n)
    const before = await count()

    await call('retireWalletAccount', {}, b)
    await rename(' NEQUI ', 'CARD')
    expect(await code(call('saveWalletAccount', { input }, b))).toBe('WALLET_METHOD_INVALID')
    await rename(' NEQUI ', 'DIGITAL_WALLET')
    expect((await call('saveWalletAccount', { input }, b)).payId).not.toBe(b.wallet)
    expect(await count()).toBe(before)
  })

  it('el registro exige el saldo cubierto y el mismo ambiente dentro de su transacción', async () => {
    const { saleSettler } = require('../main/sale-settler') as typeof import('../main/sale-settler')
    const { repository } = lazy().factory.walletContext(STORE)
    const operator = { id: cashier.id, storeId: STORE, canApproveDiscount: true, tables: 'ALL' as const, orders: 'ALL' as const }
    const before = await snapshot()
    const opened = await call('startWalletCheckout', { sale: sale('X-23', 5), amount: '100' })

    nequi.pay(opened.attempt.qrValue)
    expect(await refresh(opened.id)).toMatchObject({ receivedMinor: '10000', outstandingMinor: '40000' })
    const settler = (environment: 'QA' | 'PRODUCTION') => saleSettler({ storeId: STORE, repository, environment: () => environment, stock: stockHold(STORE), advances: advanceBook(STORE, repository) })

    expect(await settler('QA').settle((await repository.checkout(opened.id))!, operator)).toMatchObject({ ok: false, covered: false })
    const paid = await paidWithoutSale('X-24')

    expect(await settler('PRODUCTION').settle((await repository.checkout(paid.id))!, operator)).toMatchObject({ ok: false, covered: false })
    expect(await snapshot()).toEqual(before)
    expect(await settler('QA').settle((await repository.checkout(paid.id))!, operator)).toMatchObject({ ok: true })
    // La incidencia se cierra en la misma transacción que la venta.
    expect(await incidents(paid.id)).toEqual([])
  })

  it('una pasada registra lo ya pagado antes de consultar otros QR', async () => {
    const paid = await paidWithoutSale('X-25')
    const waiting = await call('startWalletCheckout', { sale: sale('X-26', 5) })
    let during = ''

    await due()
    nequi.beforeStatus = async () => { nequi.beforeStatus = null; during = (await call('walletCheckout', { id: paid.id })).status }
    await lazy().worker.runWallet(STORE)
    expect(during).toBe('COMPLETED')
    await call('releaseWalletCheckout', { id: waiting.id })
  })

  const pendingIds = async (shop = a): Promise<string[]> => (await call('walletPendingCheckouts', { limit: 100 }, shop)).map((row: Row) => row.id)
  const background = async (): Promise<void> => { await due(); await lazy().worker.runWallet(STORE) }
  /** Abono recibido y un segundo QR sin confirmar, ambos soltados con autorización. */
  const releasedWithDoubt = async (ref: string): Promise<any> => {
    const opened = await call('startWalletCheckout', { sale: sale(ref, 5), amount: '200' })

    nequi.pay(opened.attempt.qrValue)
    await refresh(opened.id)
    const second = (await call('nextWalletQr', { id: opened.id })).attempt

    nequi.fault = 'HTTP_500'
    for (let i = 0; i < 4; i++) await refresh(opened.id)
    await exec(`UPDATE ${t('wallet_attempts')} SET "failingSinceMs"=0 WHERE "id"=:id`, { id: second.id })
    expect((await refresh(opened.id)).attempt.status).toBe('REVERSAL_REQUIRED')
    expect(await call('releaseWalletCheckout', { id: opened.id, reason: 'El cliente se fue' })).toMatchObject({ status: 'REVIEW', attempt: { status: 'RELEASED' } })
    expect((await incidents(opened.id)).sort()).toEqual(['PARTIAL_FUNDS', 'UNCONFIRMED'])

    return { ...opened, second }
  }

  it('la última duda se cierra sola cuando Nequi responde: el cobro en revisión termina y la venta se puede cobrar', async () => {
    const opened = await releasedWithDoubt('X-28')
    const before = await snapshot()

    expect(await resolve(opened.id, 'PARTIAL_FUNDS')).toBe('OK')
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ status: 'REVIEW' })
    nequi.fault = null
    expect(await refresh(opened.id)).toMatchObject({ status: 'CANCELLED', attempt: { status: 'RELEASED' } })
    expect(await incidents(opened.id)).toEqual([])
    expect(await snapshot()).toEqual(before)
    expect(await register(cashSale('X-28', 5))).toMatchObject({ success: true })
  })

  it('la respuesta no cierra un cobro con el abono todavía por devolver', async () => {
    const opened = await releasedWithDoubt('X-29')

    nequi.fault = null
    expect(await refresh(opened.id)).toMatchObject({ status: 'REVIEW' })
    await background()
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ status: 'REVIEW' })
    expect(await incidents(opened.id)).toEqual(['PARTIAL_FUNDS'])
    expect(await resolve(opened.id, 'PARTIAL_FUNDS')).toBe('OK')
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ status: 'CANCELLED' })
  })

  it('el proceso de fondo cierra un cobro en revisión sin nada pendiente, y solo ese', async () => {
    const [stuck, doubtful] = [await call('startWalletCheckout', { sale: sale('X-30', 5) }), await releasedWithDoubt('X-31')]

    expect(await resolve(doubtful.id, 'PARTIAL_FUNDS')).toBe('OK')
    await call('releaseWalletCheckout', { id: stuck.id, reason: 'El cliente se fue' })
    await exec(`UPDATE ${t('wallet_checkouts')} SET "status"='REVIEW' WHERE "id"=:id`, { id: stuck.id })
    await background()
    expect(await call('walletCheckout', { id: stuck.id })).toMatchObject({ status: 'CANCELLED' })
    expect(await call('walletCheckout', { id: doubtful.id })).toMatchObject({ status: 'REVIEW' })
    nequi.fault = null
    await background()
    expect(await call('walletCheckout', { id: doubtful.id })).toMatchObject({ status: 'CANCELLED' })
  })

  it('el intento cambió entre leerlo y escribirlo: no queda recibo, ni aviso, ni venta', async () => {
    const opened = await unsure('X-32')
    const before = await snapshot()
    const { service, repository } = lazy().factory.walletContext(STORE)
    const read = repository.attempt.bind(repository)

    nequi.pay(opened.attempt.qrValue)
    await exec(`UPDATE ${t('wallet_attempts')} SET "status"='REVERSING' WHERE "id"=:id`, { id: opened.attempt.id })
    const stale = jest.spyOn(repository, 'attempt').mockImplementation(async (id, transaction) => ({ ...(await read(id, transaction))!, status: 'REVERSAL_REQUIRED' as const }))

    await service.check(opened.attempt.id, true)
    expect(stale).toHaveBeenCalledTimes(2)
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ status: 'OPEN', receivedMinor: '0', receipts: [], attempt: { status: 'REVERSING' } })
    expect(await incidents(opened.id)).toEqual(['UNCONFIRMED'])
    expect(await snapshot()).toEqual(before)
    stale.mockRestore()
    // La consulta siguiente ve el reverso solicitado: el dinero queda anotado y no cuenta para la venta.
    await service.check(opened.attempt.id, true)
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ status: 'OPEN', receivedMinor: '0', receipts: [{ status: 'REVIEW' }], attempt: { status: 'REVERSING' } })
    expect(await snapshot()).toEqual(before)
  })

  it('la consulta que pide una persona no espera el turno largo, pero varios toques seguidos preguntan una sola vez', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('X-34B', 5) })
    const answered = async (agoMs: number): Promise<void> => {
      await exec(`UPDATE ${t('wallet_attempts')} SET "nextCheckAtMs"=:next, "updatedAtMs"=:at WHERE "id"=:id`, { id: opened.attempt.id, next: Date.now() + 240_000, at: Date.now() - agoMs })
    }
    const ask = async (): Promise<Row> => await call('refreshWalletCheckout', { id: opened.id })
    const asked = nequi.count('getStatusPayment')

    await answered(1_000)
    await ask()
    expect(nequi.count('getStatusPayment')).toBe(asked)
    await answered(6_000)
    await Promise.all([ask(), ask(), ask(), ask()])
    expect(nequi.count('getStatusPayment')).toBe(asked + 1)
    // El proceso de fondo sí respeta la espera larga.
    await answered(6_000)
    await lazy().factory.walletContext(STORE).service.check(opened.attempt.id)
    expect(nequi.count('getStatusPayment')).toBe(asked + 1)
    nequi.pay(opened.attempt.qrValue)
    expect(await ask()).toMatchObject({ status: 'COMPLETED' })
  })

  it('el cobro cambió al confirmar el pago: se deshace también el recibo y la próxima consulta lo registra', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('X-33', 5) })
    const before = await snapshot()
    const { service, repository } = lazy().factory.walletContext(STORE)

    nequi.pay(opened.attempt.qrValue)
    jest.spyOn(repository, 'moveCheckout').mockResolvedValueOnce(false)
    await service.check(opened.attempt.id, true)
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ status: 'OPEN', receivedMinor: '0', receipts: [], attempt: { status: 'PENDING' } })
    expect(await snapshot()).toEqual(before)
    await service.check(opened.attempt.id, true)
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ status: 'COMPLETED', receipts: [{ status: 'APPLIED' }] })
    expect(await snapshot()).toMatchObject({ sales: before.sales + 1, wallet: before.wallet + 50_000 })
  })

  it('un error que no es de concurrencia no se calla', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('X-34', 5) })
    const { service, repository } = lazy().factory.walletContext(STORE)

    nequi.pay(opened.attempt.qrValue)
    jest.spyOn(repository, 'insertReceipt').mockRejectedValueOnce(new Error('disco lleno'))
    await expect(service.check(opened.attempt.id, true)).rejects.toThrow('disco lleno')
    expect(await refresh(opened.id)).toMatchObject({ status: 'COMPLETED' })
  })

  it('perder el cambio de estado no deja rastro de algo que no pasó', async () => {
    const paid = await paidWithoutSale('X-35')
    const { service, repository } = lazy().factory.walletContext(STORE)
    const kinds = async (id: string): Promise<string[]> => (await select(`SELECT "kind" FROM ${t('wallet_events')} WHERE "checkoutId"=:id`, { id })).map(row => row.kind)
    const operator = { id: cashier.id, storeId: STORE, canApproveDiscount: true, tables: 'ALL' as const, orders: 'ALL' as const }

    jest.spyOn(repository, 'moveCheckout').mockResolvedValueOnce(false)
    expect((await service.retrySettlement(paid.id, operator, a.sessionId)).checkout.status).toBe('OPEN')
    expect(await kinds(paid.id)).not.toContain('SETTLE_RETRIED')
    expect((await service.retrySettlement(paid.id, operator, a.sessionId)).checkout.status).toBe('COMPLETED')
    expect(await kinds(paid.id)).toContain('SETTLE_RETRIED')

    const waiting = await call('startWalletCheckout', { sale: sale('X-36', 5) })

    await exec(`UPDATE ${t('wallet_attempts')} SET "environment"='PRODUCTION' WHERE "id"=:id`, { id: waiting.attempt.id })
    jest.spyOn(repository, 'moveAttempt').mockResolvedValueOnce(false)
    await service.check(waiting.attempt.id, true)
    expect(await incidents(waiting.id)).toEqual([])
    await service.check(waiting.attempt.id, true)
    expect(await incidents(waiting.id)).toEqual(['ENVIRONMENT_MISMATCH'])
    await exec(`UPDATE ${t('wallet_attempts')} SET "environment"='QA' WHERE "id"=:id`, { id: waiting.attempt.id })

    nequi.fault = 'HTTP_500'
    await call('releaseWalletCheckout', { id: waiting.id, reason: 'El cliente se fue' })
    jest.spyOn(repository, 'moveAttempt').mockResolvedValueOnce(false)
    const lost = await service.start(sale('X-37', 5), operator)

    expect(await kinds(lost.checkout.id)).not.toContain('QR_FAILED')
  })

  it('la respuesta del reverso llegó mientras se consultaba: no se avisa que falta', async () => {
    const opened = await unsure('X-45')
    const { service, repository } = lazy().factory.walletContext(STORE)
    const read = repository.attempt.bind(repository)

    await exec(`UPDATE ${t('wallet_attempts')} SET "status"='REVERSING', "reversalSentAtMs"=1 WHERE "id"=:id`, { id: opened.attempt.id })
    jest.spyOn(repository, 'attempt').mockImplementationOnce(async id => {
      const seen = await read(id)

      await exec(`UPDATE ${t('wallet_attempts')} SET "status"='REVIEW' WHERE "id"=:id`, { id })

      return seen
    })
    await service.check(opened.attempt.id, true)
    expect(await incidents(opened.id)).not.toContain('REVERSAL_UNCONFIRMED')
    await exec(`UPDATE ${t('wallet_attempts')} SET "status"='REVERSING' WHERE "id"=:id`, { id: opened.attempt.id })
    await service.check(opened.attempt.id, true)
    expect(await incidents(opened.id)).toContain('REVERSAL_UNCONFIRMED')
  })

  it('una resolución que pierde el intento no cierra la incidencia ni el recibo', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('X-46', 5) })
    const { service, repository } = lazy().factory.walletContext(STORE)

    await call('releaseWalletCheckout', { id: opened.id })
    nequi.pay(opened.attempt.qrValue)
    await refresh(opened.id)
    const id = await incidentId(opened.id, 'LATE_PAYMENT')

    jest.spyOn(repository, 'moveAttempt').mockResolvedValueOnce(false)
    await expect(service.resolveIncident(id, cashier.id, 'Revisado en la cuenta')).rejects.toMatchObject({ code: 'WALLET_CHANGED' })
    expect(await incidents(opened.id)).toEqual(['LATE_PAYMENT'])
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ receipts: [{ status: 'REVIEW' }], attempt: { status: 'REVIEW' } })
    await service.resolveIncident(id, cashier.id, 'Revisado en la cuenta')
    expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ receipts: [{ status: 'RESOLVED' }], attempt: { status: 'FAILED' } })
  })

  it('toda transacción que decide sobre un cobro toma primero su turno', async () => {
    const { WalletRepository } = require('../infrastructure/wallet.repository') as typeof import('../infrastructure/wallet.repository')
    const proto = WalletRepository.prototype
    const locked = new WeakSet<object>()
    const early: string[] = []
    const isTx = (value: unknown): value is object => typeof value === 'object' && value !== null && 'LOCK' in value
    const lock = proto.lockCheckout

    jest.spyOn(proto, 'lockCheckout').mockImplementation(async function (this: InstanceType<typeof WalletRepository>, id, transaction) { locked.add(transaction)

 return await lock.call(this, id, transaction) })
    for (const name of ['checkout', 'attempt', 'attempts', 'receipts', 'moveCheckout', 'moveAttempt', 'moveReceipts', 'resolveEvents'] as const) {
      const original = proto[name] as (...args: unknown[]) => Promise<unknown>

      jest.spyOn(proto, name as 'checkout').mockImplementation(async function (this: InstanceType<typeof WalletRepository>, ...args: unknown[]) {
        const transaction = args.find(isTx)

        if (transaction && !locked.has(transaction)) early.push(`${name} ${new Error().stack?.split('\n').find(line => /wallet-checkout\.service|sale-settler/.test(line))?.trim() ?? ''}`)

        return await original.apply(this, args) as never
      })
    }

    const doubtful = await unsure('X-38')

    await reverse(doubtful.attempt.id)
    nequi.pay(doubtful.attempt.qrValue)
    await refresh(doubtful.id)
    await reverse(doubtful.attempt.id)
    const failed = await paidWithoutSale('X-39')

    await call('releaseWalletCheckout', { id: failed.id, reason: 'El cliente se fue' })
    await resolve(failed.id, 'PARTIAL_FUNDS')
    const replaced = await call('startWalletCheckout', { sale: sale('X-40', 5) })

    nequi.payments.get(replaced.attempt.qrValue)!.cancelled = true
    await refresh(replaced.id)
    const sold = await call('startWalletCheckout', { sale: sale('X-40', 6) })

    nequi.pay(sold.attempt.qrValue)
    expect(await refresh(sold.id)).toMatchObject({ status: 'COMPLETED' })
    const silent = await unsure('X-41')

    await exec(`UPDATE ${t('wallet_attempts')} SET "status"='REVERSING', "reversalSentAtMs"=1 WHERE "id"=:id`, { id: silent.attempt.id })
    await refresh(silent.id)
    await exec(`UPDATE ${t('wallet_checkouts')} SET "status"='REVIEW' WHERE "id"=:id`, { id: failed.id })
    await background()
    expect(await call('walletCheckout', { id: failed.id })).toMatchObject({ status: 'CANCELLED' })
    expect(early).toEqual([])
  })

  it('el turno del cobro bloquea la fila en motores con varios escritores', async () => {
    const { WalletCheckoutModel } = require('../infrastructure/db/sequelize/models/sequelize-wallet.models') as Row
    const { repository } = lazy().factory.walletContext(STORE)
    const opened = await call('startWalletCheckout', { sale: sale('X-42', 5) })
    const scoped = WalletCheckoutModel.schema(sandbox.db.tenant)
    const find = jest.spyOn(Object.getPrototypeOf(scoped), 'findOne')

    await repository.transaction(async transaction => {
      expect(await repository.lockCheckout(opened.id, transaction)).toMatchObject({ id: opened.id, status: 'OPEN' })
      expect(find).toHaveBeenLastCalledWith(expect.objectContaining({ transaction, lock: 'UPDATE' }))
    })
  })

  it('pago tardío de un cobro cancelado: lo ve quien audita, no la caja, y el reverso confirmado lo retira', async () => {
    const opened = await call('startWalletCheckout', { sale: sale('X-43', 5) }, seller())

    await call('releaseWalletCheckout', { id: opened.id }, seller())
    expect(await pendingIds()).not.toContain(opened.id)
    expect(await register(cashSale('X-43', 5))).toMatchObject({ success: true })
    const sold = await snapshot()

    nequi.pay(opened.attempt.qrValue)
    await background()
    expect(await incidents(opened.id)).toEqual(['LATE_PAYMENT'])
    expect(await pendingIds()).toContain(opened.id)
    expect(await pendingIds(seller())).not.toContain(opened.id)
    expect(await reverse(opened.attempt.id)).toMatchObject({ status: 'CANCELLED', attempt: { status: 'REVERSED' }, receipts: [{ status: 'REVERSED' }] })
    expect(await incidents(opened.id)).toEqual([])
    expect(await pendingIds()).not.toContain(opened.id)
    expect(await snapshot()).toEqual(sold)
  })

  it('pago tardío de un cobro ya vendido: se reversa ese pago y la venta no se toca', async () => {
    const opened = await unsure('X-44')

    expect(await reverse(opened.attempt.id)).toMatchObject({ status: 'OPEN', attempt: { status: 'RELEASED' } })
    const second = (await call('nextWalletQr', { id: opened.id })).attempt

    nequi.pay(second.qrValue)
    const completed = await refresh(opened.id)

    expect(completed).toMatchObject({ status: 'COMPLETED', saleId: expect.any(String) })
    const sold = await snapshot()

    expect(await pendingIds()).not.toContain(opened.id)
    // Una respuesta desconocida no es dinero: no trae de vuelta un cobro cerrado.
    nequi.fault = 'UNKNOWN_CODE'
    await background()
    expect(await incidents(opened.id)).toEqual(['UNKNOWN_RESPONSE'])
    expect(await pendingIds()).not.toContain(opened.id)
    nequi.fault = null
    nequi.pay(opened.attempt.qrValue)
    await background()
    expect(await incidents(opened.id)).toEqual(['LATE_PAYMENT'])
    expect(await pendingIds()).toContain(opened.id)
    expect(await code(reverse(second.id))).toBe('WALLET_APPLIED')
    const after = await reverse(opened.attempt.id)

    expect(after).toMatchObject({ status: 'COMPLETED', saleId: completed.saleId, outstandingMinor: '0', receivedMinor: '50000' })
    expect(after.receipts.map((row: Row) => row.status).sort()).toEqual(['APPLIED', 'REVERSED'])
    expect(await incidents(opened.id)).toEqual([])
    expect(await pendingIds()).not.toContain(opened.id)
    expect(await snapshot()).toEqual(sold)
  })

  describe('QR fijo del comercio (confirmación manual)', () => {
    const tlv = (tag: string, value: string): string => `${tag}${String(value.length).padStart(2, '0')}${value}`
    const qr = (extra: string = '', mode = '11'): string => { const body = `${tlv('00', '01')}${tlv('01', mode)}${tlv('26', tlv('00', 'CO.TEST'))}${tlv('53', '170')}${extra}${tlv('58', 'CO')}${tlv('59', 'TIENDA PRUEBA')}${tlv('60', 'BOGOTA')}6304`

 return `${body}${crc16(body)}` }
    const account = (over: Row = {}): Row => ({ input: { qrValue: qr(), holderName: 'Tienda de prueba', phone: '300 000 0001', beneficiaryVerified: true, ...over } })
    const start = async (ref: string, units: number): Promise<any> => await call('startWalletCheckout', { sale: sale(ref, units), mode: 'MANUAL' })
    const confirm = async (id: string, received: string, reference: string | null, over: Row = {}, shop = a): Promise<any> =>
      await call('confirmWalletManualPayment', { id, input: { confirmationId: randomUUID(), received, reference, cashSessionId: shop.sessionId, ...over } }, shop)
    const reserved = async (id: string): Promise<number> => Number((await select(`SELECT COALESCE(sum("quantity"-"consumedQty"-"releasedQty"),0) AS n FROM ${t('inventory_reservations')} WHERE "sessionId"=:id AND "status"='ACTIVE'`, { id }))[0].n)
    const settings = async (input: Row): Promise<any> => await call('saveWalletSettings', { input })
    const advances = async (): Promise<number> => Number((await select(`SELECT COALESCE(sum(l."creditMinor"-l."debitMinor"),0) AS n FROM ${t('journal_entry_lines')} l JOIN ${t('accounting_accounts')} c ON c."id"=l."accountId" WHERE c."code"='2805'`))[0].n)

    beforeAll(async () => { await call('saveWalletManualAccount', account()) })
    afterEach(async () => {
      process.env.POS_NEQUI_ENVIRONMENT = 'QA'
      await settings({ allowPartial: true, requireReference: true, confirmBy: 'COLLECT', holdMinutes: 60, advancePosting: false })
    })

    it('guarda el código exacto y rechaza el dañado, el de un solo cobro y el que nadie comprobó', async () => {
      expect(await code(call('saveWalletManualAccount', account({ qrValue: qr().replace('PRUEBA', 'AJENA1') })))).toBe('WALLET_QR_INVALID')
      expect(await code(call('saveWalletManualAccount', account({ qrValue: qr(tlv('54', '5000')) })))).toBe('WALLET_QR_INVALID')
      expect(await code(call('saveWalletManualAccount', account({ qrValue: qr('', '12') })))).toBe('WALLET_QR_INVALID')
      expect(await code(call('saveWalletManualAccount', account({ beneficiaryVerified: false })))).toBe('WALLET_BENEFICIARY_UNVERIFIED')
      expect((await call('walletPaymentSetup', {})).manual).toMatchObject({ active: true, qrValue: qr(), qrName: 'TIENDA PRUEBA', phone: '3000000001', payId: a.wallet })
    })

    it('$45.800: un ingreso comprobado registra una venta, con quién y qué referencia, sin tocar el proveedor', async () => {
      const before = await snapshot()
      const opened = await start('M-1', 458)

      expect(opened).toMatchObject({ mode: 'MANUAL', status: 'OPEN', environment: null, outstandingMinor: '4580000' })
      expect(await reserved(opened.id)).toBe(458)
      expect(await snapshot()).toEqual(before)
      expect(await code(confirm(opened.id, '45800.00', null))).toBe('WALLET_REFERENCE_REQUIRED')
      const paid = await confirm(opened.id, '45800.00', ' m-0001 ')

      expect(paid).toMatchObject({ status: 'COMPLETED', outstandingMinor: '0', receipts: [{ externalId: 'M0001', verification: 'MANUAL', confirmedBy: cashier.id, sessionId: a.sessionId }] })
      expect(await select(`SELECT "externalReference" AS r FROM ${t('sale_payments')} WHERE "saleId"=:id`, { id: paid.saleId })).toEqual([{ r: 'M0001' }])
      const after = await snapshot()

      expect(after).toMatchObject({ sales: before.sales + 1, wallet: before.wallet + 4_580_000, cash: before.cash, stock: before.stock - 458, drawer: before.drawer })
      expect(await reserved(opened.id)).toBe(0)
    })

    it('doble toque y dos cajas a la vez: un solo abono', async () => {
      const opened = await start('M-2', 100)
      const confirmationId = randomUUID()

      await Promise.all([confirm(opened.id, '4000.00', 'M-0002', { confirmationId }), confirm(opened.id, '4000.00', 'M-0002', { confirmationId })])
      const view = await call('walletCheckout', { id: opened.id })

      expect(view).toMatchObject({ outstandingMinor: '600000', status: 'OPEN' })
      expect(view.receipts).toHaveLength(1)
      expect(await confirm(opened.id, '6000.00', 'M-0003')).toMatchObject({ status: 'COMPLETED' })
    })

    it('una referencia respalda un solo pago aunque se escriba distinto o cambie el QR', async () => {
      const opened = await start('M-3', 50)

      expect(await code(confirm(opened.id, '5000.00', 'm 0001'))).toBe('WALLET_REFERENCE_USED')
      await call('saveWalletManualAccount', account({ holderName: 'Otro titular' }))
      expect(await code(confirm(opened.id, '5000.00', 'M-0001'))).toBe('WALLET_REFERENCE_USED')
      expect(await code(confirm(opened.id, '5000.00', 'x'))).toBe('WALLET_REFERENCE_INVALID')
      expect((await call('releaseWalletCheckout', { id: opened.id })).status).toBe('CANCELLED')
    })

    it('llegó de más: la venta recibe su valor y el excedente queda por devolver', async () => {
      const before = await snapshot()
      const opened = await start('M-4', 50)

      expect(await confirm(opened.id, '6000.00', 'M-0004')).toMatchObject({ status: 'COMPLETED' })
      expect((await snapshot()).wallet).toBe(before.wallet + 500_000)
      expect(await incidents(opened.id)).toEqual(['OVERPAYMENT'])
    })

    it('sin abonos, un valor menor no se acepta y queda escrito para devolverlo', async () => {
      await settings({ allowPartial: false })
      const opened = await start('M-5', 50)

      expect(await code(confirm(opened.id, '3000.00', 'M-0005'))).toBe('WALLET_PARTIAL_DISABLED')
      expect((await call('walletCheckout', { id: opened.id })).receipts).toHaveLength(0)
      expect(await select(`SELECT "kind" FROM ${t('wallet_events')} WHERE "checkoutId"=:id AND "kind"='PARTIAL_REJECTED'`, { id: opened.id })).toHaveLength(1)
      await call('releaseWalletCheckout', { id: opened.id })
    })

    it('si el propietario lo reserva, la caja no confirma', async () => {
      await settings({ confirmBy: 'APPROVE' })
      const opened = await start('M-6', 50)

      expect(await code(confirm(opened.id, '5000.00', 'M-0006', {}, { ...a, can: { orders: ['create'] } }))).toBe('WALLET_CONFIRM_FORBIDDEN')
      expect(await confirm(opened.id, '5000.00', 'M-0006', {}, { ...a, can: { orders: ['create'], finance: ['approve'] } })).toMatchObject({ status: 'COMPLETED' })
    })

    it('un cobro automático nunca se confirma a mano, ni soltándolo y abriendo otro para la misma venta', async () => {
      const automatic = await call('startWalletCheckout', { sale: sale('M-7', 50) })

      expect(await code(confirm(automatic.id, '5000.00', 'M-0007'))).toBe('WALLET_NOT_MANUAL')
      await call('releaseWalletCheckout', { id: automatic.id })
      expect(await code(start('M-7', 50))).toBe('WALLET_PROVIDER_PENDING')
    })

    it('funciona sin la integración automática en el equipo', async () => {
      delete process.env.POS_NEQUI_ENVIRONMENT
      const opened = await start('M-8', 50)

      expect(await confirm(opened.id, '5000.00', 'M-0008')).toMatchObject({ status: 'COMPLETED' })
      expect(await code(call('startWalletCheckout', { sale: sale('M-8b', 50) }))).not.toBe('OK')
    })

    it('en pausa no se ofrece, y el medio no se cobra por fuera mientras está activo', async () => {
      expect(await register(sale('M-9', 50))).toMatchObject({ success: false })
      await call('setWalletManualActive', { active: false })
      expect(await code(start('M-9', 50))).toBe('WALLET_NOT_CONFIGURED')
      await call('setWalletManualActive', { active: true })
    })

    it('dos ventas idénticas son dos cobros', async () => {
      const [one, two] = [await start('M-10', 50), await start('M-11', 50)]

      expect(one.id).not.toBe(two.id)
      expect(await confirm(one.id, '5000.00', 'M-0010')).toMatchObject({ status: 'COMPLETED' })
      expect(await confirm(two.id, '5000.00', 'M-0011')).toMatchObject({ status: 'COMPLETED' })
    })

    it('la última unidad se aparta una vez: el segundo cobro no abre y soltar el primero la devuelve', async () => {
      const { stock } = await snapshot()
      const [{ n }] = await select(`SELECT COALESCE(sum("quantity"-"consumedQty"-"releasedQty"),0) AS n FROM ${t('inventory_reservations')} WHERE "status"='ACTIVE'`)
      const first = await start('M-12', stock - Number(n))

      expect(await code(start('M-13', 1))).toBe('WALLET_SALE_REJECTED')
      expect(await select(`SELECT "id" FROM ${t('wallet_checkouts')} WHERE "saleReference"='M-13'`)).toHaveLength(0)
      await call('releaseWalletCheckout', { id: first.id })
      expect(await reserved(first.id)).toBe(0)
      expect((await snapshot()).stock).toBe(stock)
      const second = await start('M-13', 1)

      expect(second.status).toBe('OPEN')
      await call('releaseWalletCheckout', { id: second.id })
    })

    it('dos cajas abren a la vez por las últimas unidades: solo una las aparta', async () => {
      const { stock } = await snapshot()
      const [{ n }] = await select(`SELECT COALESCE(sum("quantity"-"consumedQty"-"releasedQty"),0) AS n FROM ${t('inventory_reservations')} WHERE "status"='ACTIVE'`)
      const results = await Promise.allSettled([start('M-20', stock - Number(n)), start('M-21', stock - Number(n))])
      const opened = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])

      expect(opened).toHaveLength(1)
      expect(results.flatMap(result => result.status === 'rejected' ? [result.reason.extensions.code] : [])).toEqual([expect.stringMatching(/^WALLET_(STOCK_UNAVAILABLE|SALE_REJECTED)$/)])
      await call('releaseWalletCheckout', { id: opened[0].id })
    })

    it('un cobro abandonado suelta su inventario; con un abono lo conserva y avisa una vez', async () => {
      const [idle, partial] = [await start('M-14', 10), await start('M-15', 20)]

      await confirm(partial.id, '500.00', 'M-0015')
      await sandbox.db.connect().query(`UPDATE ${t('wallet_checkouts')} SET "updatedAtMs"=1 WHERE "id" IN (:ids)`, { replacements: { ids: [idle.id, partial.id] } })
      const sweep = async (): Promise<void> => { await lazy().factory.walletContext(STORE).service.sweep(error => { throw error }) }

      await sweep()
      await sweep()
      expect((await call('walletCheckout', { id: idle.id })).status).toBe('CANCELLED')
      expect([await reserved(idle.id), await reserved(partial.id)]).toEqual([0, 20])
      expect(await incidents(partial.id)).toEqual(['PARTIAL_STALE'])
      expect(await confirm(partial.id, '1500.00', 'M-0016')).toMatchObject({ status: 'COMPLETED' })
    })

    it('anticipo contable activado: el abono es un pasivo que la venta cierra; apagado no hay asiento', async () => {
      const start0 = await advances()

      await settings({ advancePosting: true })
      const opened = await start('M-17', 100)

      await confirm(opened.id, '4000.00', 'M-0017')
      expect(await advances()).toBe(start0 + 400_000)
      await settings({ advancePosting: false })
      expect(await confirm(opened.id, '6000.00', 'M-0018')).toMatchObject({ status: 'COMPLETED' })
      expect(await advances()).toBe(start0)
      await snapshot()
    })

    it('la otra parte de una venta mixta pasa la misma compuerta: ni un medio con QR ni una referencia ya usada', async () => {
      const tenant = require('@shared/utils/tenant.utils').getTenantName(STORE)
      const other = String((await sandbox.db.models.PaymentMethod.schema(tenant).create({ name: 'Otra billetera', icon: 'IconQr', type: 'STATIC', paymentPriority: 31, state: 'active' })).get('payId'))
      const used = await start('M-20', 50)

      await confirm(used.id, '5000.00', 'M-0020')
      await exec(`UPDATE ${t('payment_methods')} SET "financialKind"='DIGITAL_WALLET' WHERE "payId"='${other}'`)
      await call('saveWalletManualAccount', account({ payId: other }))
      const mixed = (ref: string, line: Row): Row => { const command = sale(ref, 850, a, 30_000)

 return { ...command, paymentInputs: [command.paymentInputs[0], { ...command.paymentInputs[1], ...line }] } }
      const reason = async (command: Row): Promise<string> => await call('startWalletCheckout', { sale: command }).then(() => 'OK', (error: Error) => error.message)

      expect(await reason(mixed('M-21', { methodId: other, cashTendered: null, expectedChange: null }))).toContain('se cobra con el QR del comercio')
      expect(await reason(mixed('M-22', { authorizationReference: 'm 0020' }))).toContain('ya se usó en otro pago')
      expect(await select(`SELECT "id" FROM ${t('wallet_checkouts')} WHERE "saleReference" IN ('M-21', 'M-22')`)).toEqual([])
      // Pasó el ensayo y la referencia se usó mientras el cliente pagaba: la venta no se registra con ella.
      const opened = await call('startWalletCheckout', { sale: mixed('M-23', { authorizationReference: 'M-0024' }) })

      await exec(`UPDATE ${t('wallet_receipts')} SET "externalId"='M0024' WHERE "externalId"='M0020'`)
      nequi.pay(opened.attempt.qrValue)
      expect(await refresh(opened.id)).toMatchObject({ status: 'OPEN', saleId: null, problem: expect.stringContaining('ya se usó') })
      await exec(`UPDATE ${t('wallet_receipts')} SET "externalId"='M0020' WHERE "externalId"='M0024'`)
      await due()
      await lazy().factory.walletContext(STORE).service.sweep(error => { throw error })
      expect(await call('walletCheckout', { id: opened.id })).toMatchObject({ status: 'COMPLETED' })
      await call('saveWalletManualAccount', account({ payId: a.wallet }))
    })

    it('un ingreso confirmado a mano no paga además un QR automático', async () => {
      // Abono retenido, todavía sin venta: solo lo conoce el recibo.
      const manual = await start('M-25', 100)

      await confirm(manual.id, '5000.00', 'M9-000 25')
      const automatic = await call('startWalletCheckout', { sale: sale('M-26', 50) })

      nequi.pay(automatic.attempt.qrValue, { trnId: 'M900025' })
      expect(await refresh(automatic.id)).toMatchObject({ status: 'OPEN', attempt: { status: 'REVIEW' }, receipts: [] })
      expect(await incidents(automatic.id)).toEqual(['EXTERNAL_ID_REUSED'])
    })

    it('un abono automático todavía sin venta tampoco se confirma a mano en otra', async () => {
      const automatic = await call('startWalletCheckout', { sale: sale('M-35', 50), amount: '2000' })

      nequi.pay(automatic.attempt.qrValue, { trnId: 'M900035' })
      expect(await refresh(automatic.id)).toMatchObject({ status: 'OPEN', receipts: [{ status: 'HELD' }] })
      expect(await code(confirm((await start('M-36', 50)).id, '5000.00', 'm 900-035'))).toBe('WALLET_REFERENCE_USED')
    })

    it('un pedido en espera con un QR vivo no se cobra desde otra caja con otra referencia', async () => {
      const { pendingSalesResolvers } = require('../../pending_sales/interfaces/graphql/resolvers/pending-sales.resolver')
      const id = randomUUID()
      const saved = await pendingSalesResolvers.Mutation.savePendingSale(null, { input: { id, ticket: 'E-1', itemCount: 1, total: '5000', snapshot: JSON.stringify({ products: [{ pId: a.product, ProQuantity: 50 }] }) } }, context(a))

      expect(saved).toMatchObject({ success: true })
      const charge = (ref: string, over: Row = {}): Row => ({ ...sale(ref, 50), pendingSaleId: id, ...over })
      const opened = await call('startWalletCheckout', { sale: charge('M-27') })

      expect(await code(call('startWalletCheckout', { sale: charge('M-28') }))).toBe('WALLET_CHECKOUT_OPEN')
      const cash = await register(charge('M-29', { payId: a.cash, paymentInput: { methodId: a.cash, amountApplied: '5000.00', cashTendered: '5000.00', expectedChange: '0.00', idempotencyKey: 'cash:M-29', confirmed: true } }))

      expect(cash).toMatchObject({ success: false, message: expect.stringContaining('cobro con QR abierto') })
      nequi.pay(opened.attempt.qrValue)
      expect(await refresh(opened.id)).toMatchObject({ status: 'COMPLETED' })
    })

    it('la misma cuenta abierta en otra caja sin ningún pago cede el cobro a la nueva', async () => {
      const table = randomUUID()
      const { pendingSalesResolvers } = require('../../pending_sales/interfaces/graphql/resolvers/pending-sales.resolver')

      await pendingSalesResolvers.Mutation.savePendingSale(null, { input: { id: table, ticket: 'E-2', itemCount: 1, total: '5000', snapshot: JSON.stringify({ products: [{ pId: a.product, ProQuantity: 50 }] }) } }, context(a))
      const open = async (ref: string) => await call('startWalletCheckout', { sale: { ...sale(ref, 50), pendingSaleId: table }, mode: 'MANUAL' })
      const first = await open('M-37')
      const second = await open('M-38')

      expect(await call('walletCheckout', { id: first.id })).toMatchObject({ status: 'CANCELLED' })
      await confirm(second.id, '1000.00', 'M-0038')
      expect(await code(open('M-39'))).toBe('WALLET_CHECKOUT_OPEN')
      expect(await confirm(second.id, '4000.00', 'M-0039')).toMatchObject({ status: 'COMPLETED' })
    })

    const park = async (ticket: string): Promise<{ id: string, api: Row, charge: (ref: string, change?: Row, mode?: string) => Promise<Row> }> => {
      const id = randomUUID()
      const { Mutation: api } = require('../../pending_sales/interfaces/graphql/resolvers/pending-sales.resolver').pendingSalesResolvers

      await api.savePendingSale(null, { input: { id, ticket, itemCount: 1, total: '5000', snapshot: JSON.stringify({ products: [{ pId: a.product, ProQuantity: 50 }] }) } }, context(a))

      return { id, api, charge: async (ref, change = {}, mode = 'MANUAL') => await call('startWalletCheckout', { sale: { ...sale(ref, 50), pendingSaleId: id, ...change }, mode }) }
    }

    it('con el QR abierto el pedido no cambia ni se cancela, y lo que el cliente pagó se registra', async () => {
      const { id, charge } = await park('E-3')
      const { PendingSalesFactory } = require('../../pending_sales/main/factories/pending-sales.factory')
      const orders = PendingSalesFactory(STORE)
      const opened = await charge('M-40')
      const input = { id, ticket: 'E-3', itemCount: 1, total: '6000', snapshot: JSON.stringify({ products: [{ pId: a.product, ProQuantity: 60 }] }) }

      for (const change of [() => orders.save(input, a.operator), () => orders.claim(id, a.operator), () => orders.setStatus(id, 'CANCELLED', a.operator), () => orders.setReference(id, 'Barra', a.operator), () => orders.remove(id, a.operator)]) {
        expect(await change().then(() => 'OK', (error: Row) => error.code)).toBe('CHARGING')
      }
      expect(await confirm(opened.id, '5000.00', 'M-0040')).toMatchObject({ status: 'COMPLETED' })
    })

    it('si la cuenta cambió después de leerla, el cobro no se abre', async () => {
      const { charge } = await park('E-4')
      const { service } = lazy().factory.walletContext(STORE)

      // El cambio entra entre el ensayo y la apertura.
      jest.spyOn((service as any).deps.settler, 'rehearse').mockResolvedValue({ ok: true, message: '' })
      const raw = { ...sale('M-41', 50), pendingSaleId: (await park('E-5')).id, expectedPendingSaleVersion: 9 }

      expect(await service.start(raw, { id: a.operator } as never, null, 'MANUAL').then(() => 'OK', (error: Row) => error.message)).toContain('cambió en otro equipo')
      jest.restoreAllMocks()
      expect(await charge('M-42')).toMatchObject({ status: 'OPEN' })
    })

    it('un cobro nuevo que no se puede registrar no cierra el que otra caja tiene en pantalla', async () => {
      const { charge } = await park('E-6')
      const first = await charge('M-43')

      expect(await code(charge('M-44', { cashSessionId: 'no-existe' }))).not.toBe('OK')
      expect(await call('walletCheckout', { id: first.id })).toMatchObject({ status: 'OPEN' })
      const second = await charge('M-45')

      expect(await select(`SELECT "kind", "actorId" FROM ${t('wallet_events')} WHERE "checkoutId"=:id AND "kind"='CHECKOUT_REPLACED'`, { id: first.id })).toEqual([{ kind: 'CHECKOUT_REPLACED', actorId: a.operator }])
      await call('releaseWalletCheckout', { id: second.id })
    })

    it('todo el inventario apartado por el cobro que se reemplaza vuelve a servir para el nuevo', async () => {
      const { stock } = await snapshot()
      const [{ n }] = await select(`SELECT COALESCE(sum("quantity"-"consumedQty"-"releasedQty"),0) AS n FROM ${t('inventory_reservations')} WHERE "status"='ACTIVE'`)
      const all = stock - Number(n)
      const first = await start('M-46', all)
      const again = await start('M-46', all - 1)

      expect(again.id).not.toBe(first.id)
      await call('releaseWalletCheckout', { id: again.id })
    })

    it('un QR automático soltado tampoco se confirma a mano con otra referencia de la misma cuenta', async () => {
      const { charge } = await park('E-7')
      const automatic = await charge('M-47', {}, 'VERIFIED')

      await call('releaseWalletCheckout', { id: automatic.id })
      expect(await code(charge('M-48'))).toBe('WALLET_PROVIDER_PENDING')
    })

    it('la caja de la confirmación es la abierta de quien confirma', async () => {
      const opened = await start('M-49', 50)

      for (const cashSessionId of ['inventada', b.sessionId]) expect(await code(confirm(opened.id, '5000.00', 'M-0049', { cashSessionId }))).toBe('WALLET_SESSION_REQUIRED')
      await exec(`UPDATE ${t('cash_sessions')} SET "openedBy"='otra-persona' WHERE "id"='${a.sessionId}'`)
      expect(await code(confirm(opened.id, '5000.00', 'M-0049'))).toBe('WALLET_SESSION_REQUIRED')
      await exec(`UPDATE ${t('cash_sessions')} SET "openedBy"='${a.operator}' WHERE "id"='${a.sessionId}'`)
      expect(await confirm(opened.id, '5000.00', 'M-0049')).toMatchObject({ status: 'COMPLETED' })
    })

    it('repetir la confirmación responde igual; el mismo identificador con otro ingreso se rechaza', async () => {
      const opened = await start('M-50', 100)
      const same = { confirmationId: randomUUID() }

      await confirm(opened.id, '2000.00', 'M-0050', same)
      expect(await confirm(opened.id, '2000.00', 'M-0050', same)).toMatchObject({ receivedMinor: '200000' })
      expect(await code(confirm(opened.id, '3000.00', 'M-0050', same))).toBe('WALLET_CONFIRMATION_INVALID')
      expect(await code(confirm(opened.id, '2000.00', 'M-0051', same))).toBe('WALLET_CONFIRMATION_INVALID')
      const last = { confirmationId: randomUUID() }

      for (const _ of [1, 2]) expect(await confirm(opened.id, '9000.00', 'M-0052', last)).toMatchObject({ status: 'COMPLETED' })
    })

    it('dos abonos rechazados son dos incidencias; repetir la misma confirmación no agrega otra', async () => {
      await settings({ allowPartial: false })
      const opened = await start('M-30', 50)
      const twice = { confirmationId: randomUUID() }

      for (const over of [twice, twice, {}]) expect(await code(confirm(opened.id, '3000.00', 'M-0030', over))).toBe('WALLET_PARTIAL_DISABLED')
      expect(await incidents(opened.id)).toEqual(['PARTIAL_REJECTED', 'PARTIAL_REJECTED'])
      expect(await call('releaseWalletCheckout', { id: opened.id })).toMatchObject({ status: 'CANCELLED' })
      // El dinero se devuelve por fuera: la incidencia sigue visible, pero el cobro cancelado no tiene nada que hacer en la lista.
      expect((await call('walletPendingCheckouts', { limit: 100 })).map((row: Row) => row.id)).not.toContain(opened.id)
      const [first] = (await call('walletIncidents', {})).filter((row: Row) => row.checkoutId === opened.id)

      await call('resolveWalletIncident', { id: first.id, resolution: 'Se devolvió desde Nequi' })
      expect(await incidents(opened.id)).toEqual(['PARTIAL_REJECTED'])
    })

    it('la integración automática apagada no bloquea su medio', async () => {
      await call('setWalletManualActive', { active: false })
      expect(await register(sale('M-31', 5))).toMatchObject({ success: false })
      delete process.env.POS_NEQUI_ENVIRONMENT
      expect(await register(sale('M-31', 5))).toMatchObject({ success: true })
      process.env.POS_NEQUI_ENVIRONMENT = 'QA'
      await call('setWalletManualActive', { active: true })
    })

    it('la pausa por límite de solicitudes no cuenta como fallo, y un abono retenido no tapa a los cobros abandonados', async () => {
      const { service } = lazy().factory.walletContext(STORE)
      const held = await start('M-32', 50)

      await confirm(held.id, '1000.00', 'M-0032')
      const automatic = await call('startWalletCheckout', { sale: sale('M-33', 50) })

      jest.spyOn((service as any).deps.gateway, 'status').mockResolvedValue({ kind: 'UNAVAILABLE', code: 'THROTTLED' })
      await service.check(automatic.attempt.id, true)
      expect((await select(`SELECT "failures" FROM ${t('wallet_attempts')} WHERE "id"=:id`, { id: automatic.attempt.id }))[0].failures).toBe(0)
      jest.restoreAllMocks()
      const empty = await start('M-34', 50)
      const old = (id: string, minutes: number) => exec(`UPDATE ${t('wallet_checkouts')} SET "updatedAtMs"=${Date.now() - minutes * 60_000} WHERE "id"='${id}'`)

      await exec(`UPDATE ${t('wallet_checkouts')} SET "updatedAtMs"=${Date.now()} WHERE "status"='OPEN'`)
      await old(held.id, 300)
      await old(empty.id, 200)
      for (let pass = 0; pass < 2; pass++) await service.sweep(error => { throw error }, 1)
      expect(await call('walletCheckout', { id: empty.id })).toMatchObject({ status: 'CANCELLED' })
      expect(await call('walletCheckout', { id: held.id })).toMatchObject({ status: 'OPEN' })
    })
  })

  it('la migración no se revierte con dinero ni con cobros vivos', async () => {
    const { down } = require('../infrastructure/db/sequelize/migrations/ddl/20261228200000-wallet-payments') as typeof import('../infrastructure/db/sequelize/migrations/ddl/20261228200000-wallet-payments')
    const qi = sandbox.db.connect().getQueryInterface()
    const tenant = require('@shared/utils/tenant.utils').getTenantName(OTHER)

    await call('startWalletCheckout', { sale: sale('X-27', 5, b) }, b).catch(() => undefined)
    await expect(down(qi, sandbox.db.tenant)).rejects.toThrow('pagos electrónicos confirmados')
    await exec(`DELETE FROM ${t('wallet_receipts', b.store)}`)
    await expect(down(qi, tenant)).rejects.toThrow('sin terminar')
    await exec(`UPDATE ${t('wallet_attempts', b.store)} SET "status"='CANCELLED'`)
    await exec(`UPDATE ${t('wallet_checkouts', b.store)} SET "status"='OPEN' WHERE "id"=(SELECT MIN("id") FROM ${t('wallet_checkouts', b.store)})`)
    await expect(down(qi, tenant)).rejects.toThrow('cobros electrónicos abiertos')
    await exec(`UPDATE ${t('wallet_checkouts', b.store)} SET "status"='CANCELLED'`)
    await down(qi, tenant)
    expect(await select('SELECT "name" FROM sqlite_master WHERE "name"=:name', { name: `${tenant}.wallet_receipts` })).toEqual([])
  })
})
