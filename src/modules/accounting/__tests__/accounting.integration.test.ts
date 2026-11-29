/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Double-entry accounting driven by the REAL operations (cash, sale resolver,
 * refunds) on a temporary SQLite tenant. Every step checks that the books
 * balance and that the Cash account agrees with the session's expected cash.
 */
const STORE = 'store-acc-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const supervisor = { id: 'supervisor-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(120_000)

const load = () => ({
  cash: (actor = cashier) => require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(actor),
  refunds: require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(cashier).refunds,
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
  queries: require('../application/accounting-queries'),
  repo: new (require('../../cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(STORE)
})

const PRICE = 25000
const context = {
  restaurant: STORE,
  User: { id: cashier.id, restaurant: { idStore: STORE } },
  pubsub: { publish: jest.fn(async () => undefined) }
}

describe('Contabilidad de partida doble — integración SQLite', () => {
  let m: ReturnType<typeof load>
  let registerId: string
  let sessionId: string
  let cashId: string
  let cardId: string
  let productId: string

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const read = (fn: (tx: any) => Promise<any>): Promise<any> => m.repo.read(fn)
  const conceptBalance = (concept: string) => read(tx => m.queries.conceptBalanceMinor(tx, STORE, concept))
  const books = () => read(tx => m.queries.trialBalance(tx, STORE))
  const expectedCash = async () => BigInt((await m.cash().operations.getSession(sessionId)).expectedBalanceMinor)
  const entryCount = async () => (await read(tx => m.queries.listEntries(tx, STORE, { limit: 200 }))).length

  /** The invariant this module exists for. */
  const assertBooks = async () => {
    const balance = await books()
    expect(balance.balanced).toBe(true)
    expect(balance.totalDebit).toBe(balance.totalCredit)
  }

  beforeAll(async () => {
    await sandbox.setup()
    m = load()
    const services = m.cash()
    const register = await services.operations.saveRegister({
      code: 'CAJA-1', name: 'Caja principal', defaultFloat: '100000.00', minimumFloat: '0.00',
      closingTolerance: '0.00', blindCountRequired: false, active: true
    })
    registerId = register.id
    const methods = await services.financialMethodReader.findAll(STORE)
    cashId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    cardId = methods.find((x: { financialKind: string }) => x.financialKind === 'CARD').payId
    const product = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pName: 'Producto', pCode: 'P-1', ProPrice: PRICE, pState: 1, idStore: STORE, manageStock: true, stock: 20
    })
    productId = String(product.get('pId'))
  })
  afterAll(() => sandbox.teardown())

  const sell = (ref: string, quantity: number, methodId: string) => {
    const total = (PRICE * quantity).toFixed(2)
    const cashPaid = methodId === cashId
    return m.orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: quantity, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: methodId, cashSessionId: sessionId,
      change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: PRICE * quantity,
      paymentInput: {
        methodId, amountApplied: total, idempotencyKey: `pay-${ref}`, confirmed: true,
        ...(cashPaid ? { cashTendered: total, expectedChange: '0.00' } : {})
      }
    }, context)
  }

  it('abrir caja desde tesorería traslada efectivo; no es un ingreso', async () => {
    const opened = await m.cash().operations.open({
      registerId, details: [{ denominationMinor: '5000000', quantity: 2 }], source: 'TREASURY',
      reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashId, cardId]
    })
    sessionId = opened.id
    expect(await conceptBalance('COLLECTION_CASH')).toBe(10000000n)
    expect(await conceptBalance('CASH_SAFE')).toBe(-10000000n)
    expect(await conceptBalance('SALES_REVENUE')).toBe(0n)
    await assertBooks()
  })

  it('una venta en efectivo: Caja contra Ventas, y la caja contable cuadra con la sesión', async () => {
    expect(await sell('S-1', 2, cashId)).toMatchObject({ success: true })
    expect(await conceptBalance('COLLECTION_CASH')).toBe(15000000n)
    expect(await conceptBalance('SALES_REVENUE')).toBe(-5000000n)
    expect(await conceptBalance('COLLECTION_CASH')).toBe(await expectedCash())
    await assertBooks()
  })

  it('el movimiento SALE_CASH no contabiliza la venta por segunda vez, y el reintento tampoco', async () => {
    const before = await entryCount()
    expect(await sell('S-1', 2, cashId)).toMatchObject({ success: true })
    expect(await entryCount()).toBe(before)
    expect(await conceptBalance('SALES_REVENUE')).toBe(-5000000n)
  })

  it('una venta con tarjeta no aumenta el efectivo: va a fondos por liquidar', async () => {
    const cashBefore = await conceptBalance('COLLECTION_CASH')
    expect(await sell('S-CARD', 1, cardId)).toMatchObject({ success: true })
    expect(await conceptBalance('COLLECTION_CASH')).toBe(cashBefore)
    expect(await conceptBalance('COLLECTION_CARD')).toBe(2500000n)
    expect(await conceptBalance('SALES_REVENUE')).toBe(-7500000n)
    await assertBooks()
  })

  it('gasto, pago a proveedor y retiro de seguridad usan su cuenta específica', async () => {
    const ops = m.cash().operations
    await ops.move({ sessionId, type: 'EXPENSE', amount: '10000.00', reason: 'Bolsas', reference: 'F-1', idempotencyKey: 'exp-1' })
    await ops.move({ sessionId, type: 'SUPPLIER_PAYMENT', amount: '5000.00', reason: 'Proveedor', reference: 'F-2', idempotencyKey: 'sup-1' })
    await ops.move({ sessionId, type: 'CASH_DROP', amount: '20000.00', reason: 'Seguridad', reference: 'Bolsa 7', idempotencyKey: 'drop-1' })
    expect(await conceptBalance('OPERATING_EXPENSES')).toBe(1000000n)
    expect(await conceptBalance('ACCOUNTS_PAYABLE')).toBe(500000n)
    // The safe received the drop on top of having funded the opening.
    expect(await conceptBalance('CASH_SAFE')).toBe(-10000000n + 2000000n)
    expect(await conceptBalance('COLLECTION_CASH')).toBe(await expectedCash())
    await assertBooks()
  })

  it('revertir un movimiento crea un asiento espejo enlazado y deja el original intacto', async () => {
    const ops = m.cash().operations
    const entry = await ops.move({ sessionId, type: 'MANUAL_IN', amount: '3000.00', reason: 'Error', idempotencyKey: 'in-err' })
    expect(await conceptBalance('CASH_IN_TRANSIT')).toBe(-300000n)
    await ops.reverse({ sessionId, movementId: entry.id, reason: 'Corrección', idempotencyKey: 'rev-1' })
    expect(await conceptBalance('CASH_IN_TRANSIT')).toBe(0n)
    const [original] = await read(tx => m.queries.listEntries(tx, STORE, { sourceId: entry.id }))
    expect(original.reversedBy).toBeTruthy()
    expect(await conceptBalance('COLLECTION_CASH')).toBe(await expectedCash())
    await assertBooks()
  })

  it('una devolución parcial en efectivo revierte solo lo devuelto, vía Devoluciones en ventas', async () => {
    const line = (await m.refunds.preview('S-1')).lines[0]
    const refund = await m.refunds.request({
      saleReference: 'S-1', scope: 'SELECTED', items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }],
      cashSessionId: sessionId, reason: 'Cliente', idempotencyKey: 'ref-1'
    })
    expect(refund.status).toBe('COMPLETED')
    expect(await conceptBalance('SALES_RETURNS')).toBe(2500000n)
    // Gross revenue is untouched: returns are recorded separately.
    expect(await conceptBalance('SALES_REVENUE')).toBe(-7500000n)
    expect(await conceptBalance('COLLECTION_CASH')).toBe(await expectedCash())
    await assertBooks()
  })

  it('un faltante aprobado se reconoce al cierre; el traslado va a caja fuerte', async () => {
    const ops = m.cash().operations
    let s = await ops.getSession(sessionId)
    const expected = BigInt(s.expectedBalanceMinor)
    // Count $5.000 less than expected.
    const counted = expected - 500000n
    await ops.begin(sessionId, s.version)
    s = await ops.getSession(sessionId)
    const fifties = counted / 5000000n
    const rest = counted - fifties * 5000000n
    const details = [{ denominationMinor: '5000000', quantity: Number(fifties) }]
    if (rest > 0n) details.push({ denominationMinor: '500000', quantity: Number(rest / 500000n) })
    await ops.count({ sessionId, phase: 'CLOSING', version: s.version, details, idempotencyKey: 'count-1' })
    s = await ops.getSession(sessionId)
    expect(s.status).toBe('PENDING_APPROVAL')
    // Nothing is recognized before approval.
    expect(await conceptBalance('CASH_OVER_SHORT')).toBe(0n)
    await m.cash(supervisor).operations.approve({ sessionId, version: s.version, reason: 'Faltante revisado' })
    s = await ops.getSession(sessionId)
    const closed = await ops.finalize({ sessionId, version: s.version, retained: '0.00', destination: 'Caja fuerte', confirmedTransfer: true, idempotencyKey: 'close-1' })
    expect(closed.status).toBe('CLOSED')
    expect(await conceptBalance('CASH_OVER_SHORT')).toBe(500000n)
    // Everything left the drawer: counted cash went to the safe, the shortage to expense.
    expect(await conceptBalance('COLLECTION_CASH')).toBe(0n)
    await assertBooks()
  })

  it('los asientos son inmutables a nivel de base de datos', async () => {
    const [entry] = await read(tx => m.queries.listEntries(tx, STORE, { limit: 1 }))
    await expect(m.repo.transaction((tx: { exec: (sql: string, p: unknown) => Promise<void>, table: (n: string) => string }) =>
      tx.exec(`UPDATE ${tx.table('journal_entries')} SET "description"='x' WHERE "id"=:id`, { id: entry.id })))
      .rejects.toMatchObject({ parent: { message: expect.stringMatching(/JOURNAL_IMMUTABLE/) } })
    await expect(m.repo.transaction((tx: { exec: (sql: string, p: unknown) => Promise<void>, table: (n: string) => string }) =>
      tx.exec(`DELETE FROM ${tx.table('journal_entry_lines')} WHERE "entryId"=:id`, { id: entry.id })))
      .rejects.toMatchObject({ parent: { message: expect.stringMatching(/JOURNAL_IMMUTABLE/) } })
  })

  it('el menú del comercio incluye Contabilidad dentro de Caja y contabilidad', async () => {
    const { SUB_MODULES_MODEL } = require('../../modules/infrastructure/db/sequelize/models/sequelize-sub-modules.model')
    const { MODULES_MODEL } = require('../../modules/infrastructure/db/sequelize/models/sequelize-modules.model')
    const rows = await sandbox.db.connect().query(
      `SELECT s."smName" FROM "${sandbox.db.tenant}.${SUB_MODULES_MODEL}" s
       JOIN "${sandbox.db.tenant}.${MODULES_MODEL}" m ON m."mId" = s."mId"
       WHERE m."mName" = 'Caja y contabilidad' ORDER BY s."smPriority"`,
      { type: 'SELECT' })
    expect(rows.map((r: { smName: string }) => r.smName)).toEqual(['Cajas', 'Contabilidad'])
  })

  it('el libro mayor de Caja termina en el mismo saldo que el balance', async () => {
    const accounts = await read(tx => m.queries.listAccounts(tx, STORE))
    const cashAccount = accounts.find((a: { concepts: string[] }) => a.concepts.includes('COLLECTION_CASH'))
    const ledger = await read(tx => m.queries.generalLedger(tx, STORE, { accountId: cashAccount.id }))
    expect(ledger.closingBalance).toBe('0.00')
    expect(ledger.movements.length).toBeGreaterThan(5)
  })
})
