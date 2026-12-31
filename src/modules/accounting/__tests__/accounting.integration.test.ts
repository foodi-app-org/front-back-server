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
        ...(cashPaid ? { cashTendered: total, expectedChange: '0.00' } : { authorizationReference: `AUT-${ref}` })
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
    // H15: COLLECTION_CARD comparte 138095 con los demás medios: su "saldo de concepto" no existe; se lee la cuenta.
    await expect(conceptBalance('COLLECTION_CARD')).rejects.toMatchObject({ code: 'ACCOUNTING_CONCEPT_SHARED_ACCOUNT' })
    expect((await books()).rows.find((r: { code: string }) => r.code === '138095').debitBalance).toBe('25000.00')
    expect(await conceptBalance('SALES_REVENUE')).toBe(-7500000n)
    await assertBooks()
  })

  it('gasto, pago a proveedor y retiro de seguridad usan su cuenta específica', async () => {
    const ops = m.cash().operations

    await ops.move({ sessionId, type: 'EXPENSE', amount: '10000.00', reason: 'Bolsas', reference: 'F-1', idempotencyKey: 'exp-1' })
    // R7.02: sin compra registrada no hay 2205 que cancelar; sin clasificación se rechaza y nada se registra.
    const before = await entryCount()

    await expect(ops.move({ sessionId, type: 'SUPPLIER_PAYMENT', amount: '5000.00', reason: 'Proveedor', reference: 'F-2', idempotencyKey: 'sup-0' }))
      .rejects.toMatchObject({ code: 'SUPPLIER_PAYMENT_CLASSIFICATION_REQUIRED' })
    await expect(ops.move({ sessionId, type: 'SUPPLIER_PAYMENT', amount: '5000.00', reason: 'Proveedor', reference: 'F-2', idempotencyKey: 'sup-x', accountingConcept: 'ACCOUNTS_PAYABLE' }))
      .rejects.toMatchObject({ code: 'SUPPLIER_PAYMENT_CLASSIFICATION_REQUIRED' })
    expect(await entryCount()).toBe(before)
    await ops.move({ sessionId, type: 'SUPPLIER_PAYMENT', amount: '5000.00', reason: 'Proveedor', reference: 'F-2', idempotencyKey: 'sup-1', accountingConcept: 'OPERATING_EXPENSES' })
    await ops.move({ sessionId, type: 'CASH_DROP', amount: '20000.00', reason: 'Seguridad', reference: 'Bolsa 7', idempotencyKey: 'drop-1' })
    expect(await conceptBalance('OPERATING_EXPENSES')).toBe(1000000n + 500000n)
    expect(await conceptBalance('SUPPLIER_ADVANCES')).toBe(0n)
    // 2205 Proveedores nunca queda con saldo deudor.
    expect(await conceptBalance('ACCOUNTS_PAYABLE')).toBe(0n)
    // H4: la clasificación queda persistida en el movimiento (reconstruible y visible en caja).
    const persisted = await read(tx => tx.query(`SELECT "accountingConcept" FROM ${tx.table('cash_movements')} WHERE "idempotencyKey" IN ('sup-1','exp-1') ORDER BY "idempotencyKey"`))

    expect(persisted.map((r: { accountingConcept: string | null }) => r.accountingConcept)).toEqual([null, 'OPERATING_EXPENSES'])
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

  it('los asientos de UNA venta se consultan por su referencia: cobro y devolución, sin mezclar otras ventas', async () => {
    const entries = await read(tx => m.queries.listEntries(tx, STORE, { saleReference: 'S-1', limit: 100 }))
    const kinds = entries.map((entry: { sourceType: string }) => entry.sourceType)

    expect(kinds).toEqual(expect.arrayContaining(['SALE_PAYMENT', 'REFUND_PAYMENT']))
    // Todo asiento devuelto pertenece a la venta (alguna de sus líneas) o revierte a uno que sí.
    const saleIds = new Set(entries.flatMap((entry: { lines: Array<{ saleId: string | null }> }) => entry.lines.map(line => line.saleId).filter(Boolean)))

    expect(saleIds.size).toBe(1)
    // Otra venta no trae los asientos de S-1, y una referencia inexistente devuelve lista vacía.
    const other = await read(tx => m.queries.listEntries(tx, STORE, { saleReference: 'S-TIP', limit: 100 }))
    const otherIds = new Set(other.flatMap((entry: { lines: Array<{ saleId: string | null }> }) => entry.lines.map(line => line.saleId).filter(Boolean)))

    expect([...otherIds].filter(id => saleIds.has(id as string))).toEqual([])
    expect(await read(tx => m.queries.listEntries(tx, STORE, { saleReference: 'NO-EXISTE', limit: 100 }))).toEqual([])
  })

  it('pago de propinas (TIP_PAYOUT): baja 28150501 contra caja, nunca más de lo cobrado', async () => {
    const ops = m.cash().operations
    const tipsBefore = await conceptBalance('TIPS_PAYABLE')
    const total = (PRICE + 5000).toFixed(2)

    expect(await m.orders.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: 'CART-TIP', refCodePid: 'REF-TIP', cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: 'S-TIP', shoppingCartRefCode: 'CART-TIP', payId: cashId, cashSessionId: sessionId,
      change: 0, tip: 5000, valueDelivery: 0, totalProductsPrice: PRICE,
      paymentInput: { methodId: cashId, amountApplied: total, idempotencyKey: 'pay-S-TIP', confirmed: true, cashTendered: total, expectedChange: '0.00' }
    }, context)).toMatchObject({ success: true })
    expect(await conceptBalance('TIPS_PAYABLE')).toBe(tipsBefore - 500000n)
    const cashBefore = await expectedCash()
    const entriesBefore = await entryCount()

    // Más de lo que hay en 28150501: se rechaza sin asiento ni movimiento.
    await expect(ops.move({ sessionId, type: 'TIP_PAYOUT', amount: '5050.00', reason: 'Propinas turno', reference: 'Planilla 1', idempotencyKey: 'tip-x' }))
      .rejects.toMatchObject({ code: 'TIP_PAYOUT_EXCEEDS_PAYABLE' })
    await expect(ops.move({ sessionId, type: 'TIP_PAYOUT', amount: '3000.00', reason: 'Propinas turno', idempotencyKey: 'tip-noref' }))
      .rejects.toMatchObject({ code: 'REFERENCE_REQUIRED' })
    expect(await entryCount()).toBe(entriesBefore)
    const paid = await ops.move({ sessionId, type: 'TIP_PAYOUT', amount: '3000.00', reason: 'Propinas turno', reference: 'Planilla 1', idempotencyKey: 'tip-1' })

    expect(paid).toMatchObject({ type: 'TIP_PAYOUT', direction: 'OUT', amountMinor: '300000' })
    // Reintento idempotente: mismo movimiento, sin segundo asiento.
    expect(await ops.move({ sessionId, type: 'TIP_PAYOUT', amount: '3000.00', reason: 'Propinas turno', reference: 'Planilla 1', idempotencyKey: 'tip-1' })).toMatchObject({ id: paid.id })
    expect(await entryCount()).toBe(entriesBefore + 1)
    expect(await conceptBalance('TIPS_PAYABLE')).toBe(tipsBefore - 200000n)
    expect(await expectedCash()).toBe(cashBefore - 300000n)
    // Ni gasto ni traslado.
    const expensesBefore = await conceptBalance('OPERATING_EXPENSES')

    await expect(ops.move({ sessionId, type: 'TIP_PAYOUT', amount: '2050.00', reason: 'Resto', reference: 'Planilla 2', idempotencyKey: 'tip-2' }))
      .rejects.toMatchObject({ code: 'TIP_PAYOUT_EXCEEDS_PAYABLE' })
    await ops.move({ sessionId, type: 'TIP_PAYOUT', amount: '2000.00', reason: 'Resto', reference: 'Planilla 2', idempotencyKey: 'tip-3' })
    expect(await conceptBalance('TIPS_PAYABLE')).toBe(tipsBefore)
    expect(await conceptBalance('OPERATING_EXPENSES')).toBe(expensesBefore)
    expect(await conceptBalance('COLLECTION_CASH')).toBe(await expectedCash())
    await assertBooks()
  })

  it('redondeo de efectivo con consentimiento: la venta queda completa, la caja recibe lo cobrado y la diferencia va a 5395', async () => {
    // $10.020 no se puede pagar con moneda mínima de $50: se cobran $10.000 si el cajero lo acepta.
    const odd = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
      pName: 'Impar', pCode: 'P-ODD', ProPrice: 10020, pState: 1, idStore: STORE, manageStock: true, stock: 5
    })
    const oddId = String(odd.get('pId'))
    const sellOdd = (ref: string, roundDown: boolean) => m.orders.Mutation.registerSalesStore(null, {
      input: [{ pId: oddId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashId, cashSessionId: sessionId,
      change: 1000, tip: 0, valueDelivery: 0, totalProductsPrice: 10020,
      paymentInput: {
        methodId: cashId, amountApplied: '10020.00', idempotencyKey: `pay-${ref}`, confirmed: true,
        cashTendered: '11000.00', expectedChange: '1000.00', ...(roundDown ? { cashRoundDown: true } : {})
      }
    }, context)

    // Sin consentimiento se rechaza como hoy.
    expect(await sellOdd('S-ODD-0', false)).toMatchObject({ success: false })

    const revenue = await conceptBalance('SALES_REVENUE')
    const cash = await conceptBalance('COLLECTION_CASH')

    expect(await sellOdd('S-ODD-1', true)).toMatchObject({ success: true })
    expect(await conceptBalance('SALES_REVENUE')).toBe(revenue - 1002000n)
    expect(await conceptBalance('COLLECTION_CASH')).toBe(cash + 1000000n)
    expect(await conceptBalance('CASH_ROUNDING')).toBe(2000n)
    expect(await conceptBalance('COLLECTION_CASH')).toBe(await expectedCash())
    await assertBooks()

    // Trazabilidad y conciliación del cobro.
    const { verifyPayments } = require('../../payments/domain/services/payment-verification')
    const { normalize } = require('../../cash_management/application/use-cases/cash-operations')
    const [payment] = (await read(tx => tx.query(`SELECT * FROM ${tx.table('sale_payments')} WHERE "idempotencyKey"='pay-S-ODD-1'`, {}))).map(normalize)

    expect(payment).toMatchObject({ amountAppliedMinor: '1002000', settlementAmountMinor: '1000000', roundingDeltaMinor: '-2000', cashTenderedMinor: '1100000', cashChangeMinor: '100000' })
    expect(JSON.parse(payment.policySnapshot)).toMatchObject({ rule: 'DOWN', unitMinor: '5000' })
    const movements = (await read(tx => tx.query(`SELECT * FROM ${tx.table('cash_movements')} WHERE "paymentId"=:id`, { id: payment.id }))).map(normalize)

    expect(verifyPayments('1002000', [payment], movements)).toMatchObject({
      paymentVerification: 'MATCHED', cashPostingVerification: 'MATCHED', settledMinor: '1000000', roundingMinor: '-2000'
    })
    // El reporte de caja del turno expone el redondeo absorbido.
    const report = await m.cash().operations.report(sessionId)

    expect(report.roundingMinor).toBe('-2000')
    expect(report.paymentPostingVerification).toBe('MATCHED')

  })

  // Venta de prueba en efectivo: cantidad de un producto con consentimiento opcional de redondeo.
  const sellCash = async (ref: string, pId: string, quantity: number, unitPrice: number, tendered: string, change: string, roundDown: boolean) =>
    m.orders.Mutation.registerSalesStore(null, {
      input: [{ pId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: quantity, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashId, cashSessionId: sessionId,
      change: Number(change), tip: 0, valueDelivery: 0, totalProductsPrice: unitPrice * quantity,
      paymentInput: {
        methodId: cashId, amountApplied: (unitPrice * quantity).toFixed(2), idempotencyKey: `pay-${ref}`, confirmed: true,
        cashTendered: tendered, expectedChange: change, ...(roundDown ? { cashRoundDown: true } : {})
      }
    }, context)
  const paymentOf = async (key: string) => {
    const { normalize } = require('../../cash_management/application/use-cases/cash-operations')

    return (await read(tx => tx.query(`SELECT * FROM ${tx.table('sale_payments')} WHERE "idempotencyKey"=:key`, { key }))).map(normalize)
  }
  const createProduct = async (name: string, price: number) => String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
    pName: name, pCode: `P-${name}`, ProPrice: price, pState: 1, idStore: STORE, manageStock: true, stock: 10
  })).get('pId'))

  it('nunca redondea una venta a $0 y el flag no altera un total exacto', async () => {
    const mini = await createProduct('Mini', 30)
    const cash = await conceptBalance('COLLECTION_CASH')
    const zero = await sellCash('S-ZERO', mini, 1, 30, '0.00', '0.00', true)

    expect(zero).toMatchObject({ success: false })
    expect(JSON.stringify(zero)).toMatch(/moneda mínima|CASH_ROUNDING_TO_ZERO/)
    expect(await paymentOf('pay-S-ZERO')).toHaveLength(0)
    expect(await conceptBalance('COLLECTION_CASH')).toBe(cash)

    // Total representable con el flag: la regla registrada sigue siendo la de la caja.
    expect(await sellCash('S-EXACT', productId, 1, PRICE, '25000.00', '0.00', true)).toMatchObject({ success: true })
    const [exact] = await paymentOf('pay-S-EXACT')

    expect(exact).toMatchObject({ settlementAmountMinor: '2500000', roundingDeltaMinor: '0' })
    expect(JSON.parse(exact.policySnapshot)).toMatchObject({ rule: 'REJECT' })
  })

  it('reintento idempotente de un cobro redondeado: un solo pago; cambiar el consentimiento es conflicto', async () => {
    const odd = await createProduct('Impar2', 10020)

    expect(await sellCash('S-IDEM', odd, 1, 10020, '10000.00', '0.00', true)).toMatchObject({ success: true })
    const rounding = await conceptBalance('CASH_ROUNDING')

    expect(await sellCash('S-IDEM', odd, 1, 10020, '10000.00', '0.00', true)).toMatchObject({ success: true })
    expect(await paymentOf('pay-S-IDEM')).toHaveLength(1)
    expect(await conceptBalance('CASH_ROUNDING')).toBe(rounding)
    // Mismo intento sin consentimiento: no es el mismo request, no se registra otro pago.
    expect(await sellCash('S-IDEM', odd, 1, 10020, '10000.00', '0.00', false)).toMatchObject({ success: false })
    expect(await paymentOf('pay-S-IDEM')).toHaveLength(1)
    // Anulación total de la venta redondeada: devuelve el efectivo cobrado y revierte el redondeo.
    const returns = await conceptBalance('SALES_RETURNS')
    const cashBefore = await conceptBalance('COLLECTION_CASH')
    const cancellations = require('../../sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory(cashier)
    const view = await cancellations.request({ saleReference: 'S-IDEM', reason: 'Prueba', idempotencyKey: 'cancel-idem', disposition: 'RESTOCK', cashSessionId: sessionId, expectedCashMinor: '1000000' })

    expect(view.cancellationStatus).toBe('FINANCIALLY_CANCELLED')
    expect(view.commercialStatus).toBe('FULLY_REFUNDED')
    expect(view.originalCollectedMinor).toBe('1000000')
    expect(await conceptBalance('SALES_RETURNS')).toBe(returns + 1002000n)
    expect(await conceptBalance('COLLECTION_CASH')).toBe(cashBefore - 1000000n)
    expect(await conceptBalance('CASH_ROUNDING')).toBe(rounding - 2000n)
    expect(await conceptBalance('COLLECTION_CASH')).toBe(await expectedCash())
    await assertBooks()
  })

  it('precio no representable con descuento %: el redondeo se calcula sobre el neto con centavos', async () => {
    const combo = await createProduct('Combo899', 899)
    // $899 − 2% = $881,02 → se cobran $850 en efectivo (redondeo −$31,02). La venta queda por $881,02.
    const sale = await m.orders.Mutation.registerSalesStore(null, {
      input: [{ pId: combo, shoppingCartRefCode: 'CART-S-DISC', refCodePid: 'REF-S-DISC', cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: 'S-DISC', shoppingCartRefCode: 'CART-S-DISC', payId: cashId, cashSessionId: sessionId,
      change: 150, tip: 0, valueDelivery: 0, totalProductsPrice: 881.02, discount: { type: 'PERCENT', value: 2 },
      paymentInput: { methodId: cashId, amountApplied: '881.02', idempotencyKey: 'pay-S-DISC', confirmed: true, cashTendered: '1000.00', expectedChange: '150.00', cashRoundDown: true }
    }, context)

    expect(sale).toMatchObject({ success: true })
    const [payment] = await paymentOf('pay-S-DISC')

    expect(payment).toMatchObject({ amountAppliedMinor: '88102', settlementAmountMinor: '85000', roundingDeltaMinor: '-3102', cashTenderedMinor: '100000', cashChangeMinor: '15000' })
    expect(await conceptBalance('COLLECTION_CASH')).toBe(await expectedCash())
    await assertBooks()
    // Devolución total: se entrega exactamente lo cobrado y el redondeo de la venta vuelve a cero.
    const rounding = await conceptBalance('CASH_ROUNDING')
    const quote = await m.refunds.quoteCash({ saleReference: 'S-DISC', scope: 'FULL_REMAINING', cashSessionId: sessionId })

    expect(quote).toEqual({ electronicMinor: '0', amountMinor: '88102', cashMinor: '85000', roundingMinor: '-3102', representable: true, taxes: [] })
    await m.refunds.request({ saleReference: 'S-DISC', scope: 'FULL_REMAINING', cashSessionId: sessionId, reason: 'Total', idempotencyKey: 'ref-disc', expectedCashMinor: '85000' })
    expect(await conceptBalance('CASH_ROUNDING')).toBe(rounding - 3102n)
    expect(await conceptBalance('COLLECTION_CASH')).toBe(await expectedCash())
    await assertBooks()
  })

  it('devoluciones parcial y total de una venta redondeada: efectivo exacto, redondeo revertido, venta devuelta total', async () => {
    const odd = await createProduct('Impar3', 10020)

    // 2 × $10.020 = $20.040 → se cobran $20.000 (redondeo −$40).
    expect(await sellCash('S-PART', odd, 2, 10020, '20000.00', '0.00', true)).toMatchObject({ success: true })
    const rounding = await conceptBalance('CASH_ROUNDING')
    const returns = await conceptBalance('SALES_RETURNS')
    const cash = await conceptBalance('COLLECTION_CASH')
    const preview = await m.refunds.preview('S-PART')

    expect(preview.refundableMerchandiseMinor).toBe('2004000')
    const line = preview.lines[0].shoppingCartId

    // La cotización (lo que ve el cajero antes de entregar) es exactamente lo que se registra.
    expect(await m.refunds.quoteCash({ saleReference: 'S-PART', scope: 'SELECTED', items: [{ shoppingCartId: line, quantity: 1, disposition: 'RESTOCK' }], cashSessionId: sessionId }))
      .toEqual({ electronicMinor: '0', amountMinor: '1002000', cashMinor: '1000000', roundingMinor: '-2000', representable: true, taxes: [] })
    // Si lo que se entregaría ya no es lo cotizado, se rechaza sin mover dinero.
    await expect(m.refunds.request({ saleReference: 'S-PART', scope: 'SELECTED', items: [{ shoppingCartId: line, quantity: 1, disposition: 'RESTOCK' }], cashSessionId: sessionId, reason: 'Parcial', idempotencyKey: 'ref-part-x', expectedCashMinor: '1005000' }))
      .rejects.toMatchObject({ code: 'REFUND_CASH_CHANGED' })
    await expect(m.refunds.request({ saleReference: 'S-PART', scope: 'SELECTED', items: [{ shoppingCartId: line, quantity: 1, disposition: 'RESTOCK' }], cashSessionId: sessionId, reason: 'Parcial', idempotencyKey: 'ref-part-y', expectedCashMinor: '1.5' }))
      .rejects.toMatchObject({ code: 'REFUND_INVALID_INPUT' })
    expect(await conceptBalance('COLLECTION_CASH')).toBe(cash)
    const first = await m.refunds.request({ saleReference: 'S-PART', scope: 'SELECTED', items: [{ shoppingCartId: line, quantity: 1, disposition: 'RESTOCK' }], cashSessionId: sessionId, reason: 'Parcial', idempotencyKey: 'ref-part-1', expectedCashMinor: '1000000' })

    expect(first).toMatchObject({ status: 'COMPLETED', amountMinor: '1002000' })
    expect(await conceptBalance('COLLECTION_CASH')).toBe(cash - 1000000n)
    expect(await conceptBalance('CASH_ROUNDING')).toBe(rounding - 2000n)

    expect((await m.refunds.quoteCash({ saleReference: 'S-PART', scope: 'FULL_REMAINING', cashSessionId: sessionId })).cashMinor).toBe('1000000')
    const rest = await m.refunds.request({ saleReference: 'S-PART', scope: 'FULL_REMAINING', cashSessionId: sessionId, reason: 'Resto', idempotencyKey: 'ref-part-2' })

    expect(rest).toMatchObject({ status: 'COMPLETED', amountMinor: '1002000' })
    // Total: se entregó exactamente lo cobrado y el redondeo de la venta quedó en cero.
    expect(await conceptBalance('COLLECTION_CASH')).toBe(cash - 2000000n)
    expect(await conceptBalance('CASH_ROUNDING')).toBe(rounding - 4000n)
    expect(await conceptBalance('SALES_RETURNS')).toBe(returns + 2004000n)
    expect(await conceptBalance('COLLECTION_CASH')).toBe(await expectedCash())
    await assertBooks()

    // Reintento de la misma devolución: idempotente.
    expect((await m.refunds.request({ saleReference: 'S-PART', scope: 'FULL_REMAINING', cashSessionId: sessionId, reason: 'Resto', idempotencyKey: 'ref-part-2' })).id).toBe(rest.id)

    const { verifyPayments } = require('../../payments/domain/services/payment-verification')
    const { normalize } = require('../../cash_management/application/use-cases/cash-operations')
    const payments = (await read(tx => tx.query(`SELECT p.* FROM ${tx.table('sale_payments')} p JOIN ${tx.table('sale_index')} o ON o."saleId"=p."saleId" WHERE o."pCodeRef"='S-PART'`, {}))).map(normalize)
    const movements = (await read(tx => tx.query(`SELECT * FROM ${tx.table('cash_movements')} WHERE "paymentId" IN (:ids)`, { ids: payments.map((p: { id: string }) => p.id) }))).map(normalize)

    // Redondeo neto de la venta tras devolverla completa: cero, igual que su efecto en 5395.
    expect(verifyPayments('2004000', payments, movements)).toMatchObject({ paymentVerification: 'MATCHED', cashPostingVerification: 'MATCHED', refundMinor: '2004000', refundPhysicalMinor: '2000000', roundingMinor: '0' })

    const accounting = new (require('../../sales_refunds/application/read-models/get-refund-accounting').GetRefundAccounting)(m.repo)

    expect((await accounting.execute('S-PART')).commercialStatus).toBe('FULLY_REFUNDED')

    // getOneSalesStore: cashRounding y cashPaymentEvidence se resuelven solo si se piden, de una sola lectura.
    const parent = { idStore: STORE, pCodeRef: 'S-PART' }
    const view = await m.orders.Type.StoreOrders.cashRounding(parent, {}, context)

    expect(view).toMatchObject({ applied: true, saleTotalMinor: '2004000', collectedMinor: '2000000', roundingMinor: '-4000' })
    expect(await m.orders.Type.StoreOrders.cashPaymentEvidence(parent, {}, context)).toHaveLength(3)
    // Venta de otro comercio: nunca se lee con el actor de esta tienda.
    const foreign = { idStore: 'store-ajena', pCodeRef: 'S-PART' }

    expect(await m.orders.Type.StoreOrders.cashPaymentEvidence(foreign, {}, context)).toBeNull()
    expect(await m.orders.Type.StoreOrders.cashRounding(foreign, {}, context)).toBeNull()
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

  it('el libro diario por fechas y cursor devuelve lo mismo leyendo el rango entero o recorriendo por número', async () => {
    const ids = (rows: Array<{ id: string }>) => rows.map(row => row.id)
    // Independent oracle: every entry of the store in the range, newest number first.
    const oracle = (from: string, to: string, before: number, limit: number) => read(async tx => ids(await tx.query(
      `SELECT "id" FROM ${tx.table('journal_entries')} WHERE "idStore"=:store AND "accountingDate" BETWEEN :from AND :to AND "number" < :before
       ORDER BY "number" DESC LIMIT ${limit}`, { store: STORE, from, to, before })))
    const [{ accountingDate: today, number: top }] = await read(tx => m.queries.listEntries(tx, STORE, { limit: 1 }))

    expect(top).toBeGreaterThan(3)
    const cases: Array<[string, string, number | null, number]> = [
      [today, today, null, 2], [today, today, top, 3], [today, today, 3, 50], ['2000-01-01', today, null, 200], ['2000-01-01', '2000-01-02', null, 10]
    ]

    for (const smallRange of [5000, 0]) {
      m.queries.journalTuning.smallRange = smallRange
      for (const [from, to, before, limit] of cases) {
        const got = await read(tx => m.queries.listEntries(tx, STORE, { from, to, before, limit }))

        expect(ids(got)).toEqual(await oracle(from, to, before ?? 2147483647, limit))
      }
    }
    m.queries.journalTuning.smallRange = 5000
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

    expect(rows.map((r: { smName: string }) => r.smName)).toEqual(['Cajas', 'Contabilidad', 'Facturación electrónica', 'Corregir ventas', 'Cobros con QR'])
  })

  it('el libro mayor de Caja termina en el mismo saldo que el balance', async () => {
    const accounts = await read(tx => m.queries.listAccounts(tx, STORE))
    const cashAccount = accounts.find((a: { concepts: string[] }) => a.concepts.includes('COLLECTION_CASH'))
    const ledger = await read(tx => m.queries.generalLedger(tx, STORE, { accountId: cashAccount.id }))

    expect(ledger.closingBalance).toBe('0.00')
    expect(ledger.movements.length).toBeGreaterThan(5)
  })

  it('con la lista de movimientos limitada, el saldo final y el conteo siguen saliendo del periodo completo', async () => {
    const accounts = await read(tx => m.queries.listAccounts(tx, STORE))
    const cashAccount = accounts.find((a: { concepts: string[] }) => a.concepts.includes('COLLECTION_CASH'))
    const full = await read(tx => m.queries.generalLedger(tx, STORE, { accountId: cashAccount.id }))
    const limited = await read(tx => m.queries.generalLedger(tx, STORE, { accountId: cashAccount.id, limit: 2 }))

    expect(limited.movements).toHaveLength(2)
    expect(limited.totalMovements).toBe(full.movements.length)
    expect(limited.closingBalance).toBe(full.closingBalance)
    // El saldo acumulado de las filas mostradas no es el saldo final cuando faltan movimientos.
    expect(limited.movements[1].balance).toBe(full.movements[1].balance)
  })

  it('R7.10: cambiar un mapeo afecta solo asientos futuros (replay con el mismo hash) y queda auditado; 2895 se reclasifica con ajuste', async () => {
    const ledger = require('../application/ledger')
    const mappings = require('../application/accounting-mappings')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const write = (fn: (tx: any) => Promise<any>): Promise<any> => m.repo.transaction(fn)
    const legacy = (id: string) => ({
      sourceType: 'SALE_PAYMENT', sourceId: id, accountingDate: '2026-11-29', description: 'Venta legacy', createdBy: 'u',
      lines: [{ concept: 'COLLECTION_CASH', debitMinor: 1200000n, creditMinor: 0n },
        { concept: 'SALES_REVENUE', debitMinor: 0n, creditMinor: 700000n },
        { concept: 'UNCLASSIFIED_CHARGES', debitMinor: 0n, creditMinor: 500000n }]
    })
    const first = await write(tx => ledger.postEntry(tx, STORE, legacy('legacy-1')))
    const [before] = await read(tx => tx.query(`SELECT "requestHash" FROM ${tx.table('journal_entries')} WHERE "id"=:id`, { id: first.id }))
    const accounts = await read(tx => m.queries.listAccounts(tx, STORE))
    const revenue = accounts.find((a: { concepts: string[] }) => a.concepts.includes('SALES_REVENUE'))
    const other = accounts.find((a: { systemKey: string }) => a.systemKey === 'OTHER_INCOME')
    // Un pasivo/activo no puede mapearse a un concepto de ingreso.
    const cash = accounts.find((a: { concepts: string[] }) => a.concepts.includes('COLLECTION_CASH'))

    await expect(write(tx => mappings.updateAccountingMapping(tx, STORE, 'owner', { concept: 'SALES_REVENUE', accountId: cash.id, reason: 'x' })))
      .rejects.toMatchObject({ code: 'ACCOUNTING_MAPPING_TYPE' })
    // H1: conceptos conciliados no se remapean; una cuenta de otro concepto tampoco se reutiliza.
    const vat = accounts.find((a: { concepts: string[] }) => a.concepts.includes('TAX_PAYABLE_VAT'))
    const delivery = accounts.find((a: { concepts: string[] }) => a.concepts.includes('DELIVERY_REVENUE'))

    for (const concept of ['UNCLASSIFIED_CHARGES', 'TAX_PAYABLE_VAT', 'TAX_PAYABLE_INC', 'TIPS_PAYABLE', 'COLLECTION_CASH', 'SALES_RETURNS']) {
      await expect(write(tx => mappings.updateAccountingMapping(tx, STORE, 'owner', { concept, accountId: other.id, reason: 'x' })))
        .rejects.toMatchObject({ code: 'ACCOUNTING_CONCEPT_PROTECTED' })
    }
    await expect(write(tx => mappings.updateAccountingMapping(tx, STORE, 'owner', { concept: 'SALES_REVENUE', accountId: delivery.id, reason: 'x' })))
      .rejects.toMatchObject({ code: 'ACCOUNTING_ACCOUNT_IN_USE' })
    // H16: un concepto protegido remapeado antes de la protección (bitácora legacy) puede volver a su cuenta sembrada.
    const tips = accounts.find((a: { concepts: string[] }) => a.concepts.includes('TIPS_PAYABLE'))
    const advances = accounts.find((a: { systemKey: string }) => a.systemKey === 'CUSTOMER_ADVANCES')

    await write(async tx => {
      await tx.exec(`UPDATE ${tx.table('accounting_mappings')} SET "accountId"=:a WHERE "idStore"=:s AND "concept"='TIPS_PAYABLE'`, { a: advances.id, s: STORE })
      await tx.exec(`INSERT INTO ${tx.table('accounting_mapping_changes')} ("id","idStore","concept","previousAccountId","nextAccountId","actorId","reason","createdAt")
        VALUES ('legacy-chg',:s,'TIPS_PAYABLE',:p,:a,'old','legacy','2026-11-01T00:00:00.000Z')`, { s: STORE, p: tips.id, a: advances.id })
      // Antes de la protección, otro concepto llegó a usar 28150501 (historia): la vuelta a la cuenta sembrada no se bloquea.
      await tx.exec(`INSERT INTO ${tx.table('accounting_mapping_changes')} ("id","idStore","concept","previousAccountId","nextAccountId","actorId","reason","createdAt")
        VALUES ('legacy-ap',:s,'ACCOUNTS_PAYABLE',:p,:a,'old','legacy','2026-11-02T00:00:00.000Z')`, { s: STORE, p: tips.id, a: advances.id })
    })
    await expect(write(tx => mappings.updateAccountingMapping(tx, STORE, 'owner', { concept: 'TIPS_PAYABLE', accountId: vat.id, reason: 'x' })))
      .rejects.toMatchObject({ code: 'ACCOUNTING_CONCEPT_PROTECTED' })
    await write(tx => mappings.updateAccountingMapping(tx, STORE, 'owner', { concept: 'TIPS_PAYABLE', accountId: tips.id, reason: 'Reparar' }))
    const restored = await read(tx => tx.query(`SELECT m."accountId", (SELECT COUNT(*) FROM ${tx.table('accounting_mapping_changes')} c WHERE c."concept"='TIPS_PAYABLE') AS "n"
      FROM ${tx.table('accounting_mappings')} m WHERE m."idStore"=:s AND m."concept"='TIPS_PAYABLE'`, { s: STORE }))

    expect(restored).toEqual([{ accountId: tips.id, n: 2 }])
    // H2: remapeo a mitad de periodo; saldos, movimientos y P&G no cambian por el remapeo.
    const pnl = () => require('../../reports/infrastructure/data/profit-and-loss').loadProfitAndLoss(STORE, '2026-01-01', '2026-12-31')
    const movements = () => read(tx => m.queries.conceptMovementsMinor(tx, STORE, ['SALES_REVENUE'], { from: '2026-01-01', to: '2026-12-31' }))
    const snapshot = async () => ({ balance: await conceptBalance('SALES_REVENUE'), pnl: await pnl(), net: (await movements())[0].netCreditMinor })
    const beforeRemap = await snapshot()

    expect(beforeRemap.net).toBeGreaterThan(0n)
    await write(tx => mappings.updateAccountingMapping(tx, STORE, 'owner', { concept: 'SALES_REVENUE', accountId: other.id, reason: 'Plan del contador' }))
    expect(await snapshot()).toEqual(beforeRemap)
    // Replay del asiento existente: mismo id, mismo hash, misma cuenta (no reescribe el diario).
    const again = await write(tx => ledger.postEntry(tx, STORE, legacy('legacy-1')))

    expect(again).toMatchObject({ id: first.id, replayed: true })
    const [after] = await read(tx => tx.query(`SELECT "requestHash" FROM ${tx.table('journal_entries')} WHERE "id"=:id`, { id: first.id }))

    expect(after.requestHash).toBe(before.requestHash)
    const oldLines = (await read(tx => m.queries.getEntry(tx, STORE, first.id))).lines

    expect(oldLines.find((l: { credit: string }) => l.credit === '7000.00').accountId).toBe(revenue.id)
    const next = await write(tx => ledger.postEntry(tx, STORE, legacy('legacy-2')))
    const newLines = (await read(tx => m.queries.getEntry(tx, STORE, next.id))).lines

    expect(newLines.find((l: { credit: string }) => l.credit === '7000.00').accountId).toBe(other.id)
    const audit = await read(tx => tx.query(`SELECT * FROM ${tx.table('accounting_mapping_changes')} WHERE "concept"='SALES_REVENUE'`))

    expect(audit).toEqual([expect.objectContaining({ previousAccountId: revenue.id, nextAccountId: other.id, actorId: 'owner', reason: 'Plan del contador' })])
    await write(tx => mappings.updateAccountingMapping(tx, STORE, 'owner', { concept: 'SALES_REVENUE', accountId: revenue.id, reason: 'Revertir' }))
    // Repetir el mismo cambio no agrega bitácora; quien vio otra cuenta no pisa la vigente.
    const trail = async () => (await read(tx => tx.query(`SELECT "nextAccountId" FROM ${tx.table('accounting_mapping_changes')} WHERE "concept"='SALES_REVENUE' ORDER BY "createdAt"`))).map((row: { nextAccountId: string }) => row.nextAccountId)

    expect(await trail()).toEqual([other.id, revenue.id])
    await write(tx => mappings.updateAccountingMapping(tx, STORE, 'owner', { concept: 'SALES_REVENUE', accountId: revenue.id, reason: 'Repetido', expectedAccountId: other.id }))
    expect(await trail()).toEqual([other.id, revenue.id])
    await expect(write(tx => mappings.updateAccountingMapping(tx, STORE, 'owner', { concept: 'SALES_REVENUE', accountId: other.id, reason: 'Vieja', expectedAccountId: tips.id })))
      .rejects.toMatchObject({ code: 'ACCOUNTING_MAPPING_CHANGED' })
    expect(await trail()).toEqual([other.id, revenue.id])
    // La cuenta que tuvo SALES_REVENUE queda ligada a su historia: otro concepto no la toma.
    await expect(write(tx => mappings.updateAccountingMapping(tx, STORE, 'owner', { concept: 'DELIVERY_REVENUE', accountId: other.id, reason: 'x' })))
      .rejects.toMatchObject({ code: 'ACCOUNTING_ACCOUNT_IN_USE' })

    // Reclasificación de 2895: ajuste nuevo, idempotente, limitado al saldo.
    expect(await conceptBalance('UNCLASSIFIED_CHARGES')).toBe(-1000000n)
    const input = { target: 'DELIVERY_REVENUE', amountMinor: 600000n, reason: 'Domicilio propio', idempotencyKey: 'rc-1' }
    const deliveryBefore = await conceptBalance('DELIVERY_REVENUE')
    const adj = await write(tx => mappings.reclassifyUnclassifiedCharges(tx, STORE, 'owner', input))

    expect(adj.sourceType).toBe('ADJUSTMENT')
    expect(adj.lines.map((l: { debit: string, credit: string }) => [l.debit, l.credit])).toEqual([['6000.00', '0.00'], ['0.00', '6000.00']])
    const replay = await write(tx => mappings.reclassifyUnclassifiedCharges(tx, STORE, 'owner', input))

    expect(replay.id).toBe(adj.id)
    expect(await conceptBalance('UNCLASSIFIED_CHARGES')).toBe(-400000n)
    expect(await conceptBalance('DELIVERY_REVENUE')).toBe(deliveryBefore - 600000n)
    await expect(write(tx => mappings.reclassifyUnclassifiedCharges(tx, STORE, 'owner', { ...input, amountMinor: 400001n, idempotencyKey: 'rc-2' })))
      .rejects.toMatchObject({ code: 'ACCOUNTING_RECLASS_EXCEEDS_BALANCE' })
    // El original sigue intacto.
    expect((await read(tx => m.queries.getEntry(tx, STORE, first.id))).reversedBy).toBeNull()
    await write(tx => mappings.reclassifyUnclassifiedCharges(tx, STORE, 'owner', { ...input, amountMinor: 400000n, target: 'TIPS_PAYABLE', idempotencyKey: 'rc-3' }))
    expect(await conceptBalance('UNCLASSIFIED_CHARGES')).toBe(0n)
    await write(tx => ledger.postEntry(tx, STORE, { sourceType: 'CASH_MOVEMENT', sourceId: 'legacy-cleanup', accountingDate: '2026-11-29', description: 'x', createdBy: 'u',
      lines: [{ concept: 'SALES_REVENUE', debitMinor: 1400000n, creditMinor: 0n }, { concept: 'COLLECTION_CASH', debitMinor: 0n, creditMinor: 2400000n },
        { concept: 'DELIVERY_REVENUE', debitMinor: 600000n, creditMinor: 0n }, { concept: 'TIPS_PAYABLE', debitMinor: 400000n, creditMinor: 0n }] }))
    await assertBooks()
  })

  it('N24/H4: todo asiento toma el lock del mapeo antes del contador (orden único; un débito a 2895 espera la reclasificación)', async () => {
    const ledger = require('../application/ledger')
    const sqls: string[] = []
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const spy = (tx: any) => ({ ...tx, table: tx.table, query: tx.query, exec: (sql: string, params?: unknown) => { sqls.push(sql)

 return tx.exec(sql, params) } })
    const draft = (id: string, charge: bigint) => ({
      sourceType: 'SALE_PAYMENT', sourceId: id, accountingDate: '2026-11-29', description: 'Venta legacy', createdBy: 'u',
      lines: [{ concept: 'COLLECTION_CASH', debitMinor: 100000n + charge, creditMinor: 0n },
        { concept: 'SALES_REVENUE', debitMinor: 0n, creditMinor: 100000n },
        charge >= 0n ? { concept: 'UNCLASSIFIED_CHARGES', debitMinor: 0n, creditMinor: charge } : { concept: 'UNCLASSIFIED_CHARGES', debitMinor: -charge, creditMinor: 0n }]
    })
    const locked = () => sqls.findIndex(sql => /UPDATE .*accounting_mappings.*'UNCLASSIFIED_CHARGES'/s.test(sql))
    const counter = () => sqls.findIndex(sql => /UPDATE .*accounting_counters/s.test(sql))

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await m.repo.transaction((tx: any) => ledger.postEntry(spy(tx), STORE, draft('n24-credit', 20000n)))
    expect(locked()).toBeGreaterThanOrEqual(0)
    expect(locked()).toBeLessThan(counter())
    sqls.length = 0
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await m.repo.transaction((tx: any) => ledger.postEntry(spy(tx), STORE, draft('n24-debit', -20000n)))
    expect(locked()).toBeGreaterThanOrEqual(0)
    expect(locked()).toBeLessThan(counter())
    expect(await conceptBalance('UNCLASSIFIED_CHARGES')).toBe(0n)
  })

  it('N34: el lock exige exactamente la fila del mapeo; Postgres usa FOR UPDATE y SQLite el UPDATE no-op', async () => {
    const { lockStoreMappings } = require('../application/ledger')
    const fake = (rows: unknown[]) => {
      const sqls: string[] = []

      return { sqls, tx: { table: (n: string) => `"t"."${n}"`, exec: async (sql: string) => { sqls.push(sql) }, query: async (sql: string) => { sqls.push(sql)

 return rows } } }
    }
    const pg = fake([{ locked: 1 }])

    await lockStoreMappings(pg.tx, STORE, 'postgres')
    expect(pg.sqls).toEqual([expect.stringMatching(/^SELECT 1 AS "locked" FROM "t"\."accounting_mappings" WHERE .*'UNCLASSIFIED_CHARGES' FOR UPDATE$/)])
    const lite = fake([{ locked: 1 }])

    await lockStoreMappings(lite.tx, STORE, 'sqlite')
    expect(lite.sqls[0]).toMatch(/^UPDATE "t"\."accounting_mappings" SET "updatedAt"="updatedAt" WHERE .*'UNCLASSIFIED_CHARGES'$/)
    for (const d of ['postgres', 'sqlite']) {
      await expect(lockStoreMappings(fake([]).tx, STORE, d)).rejects.toMatchObject({ code: 'ACCOUNTING_MAPPING_MISSING' })
    }
    // Fila real ausente (SQLite): falla con error claro; la transacción se revierte y el mapeo sigue ahí.
    const rollback = new Error('rollback')

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(m.repo.transaction(async (tx: any) => {
      await tx.exec(`DELETE FROM ${tx.table('accounting_mappings')} WHERE "idStore"=:s AND "concept"='UNCLASSIFIED_CHARGES'`, { s: STORE })
      await expect(lockStoreMappings(tx, STORE)).rejects.toMatchObject({ code: 'ACCOUNTING_MAPPING_MISSING' })
      throw rollback
    })).rejects.toBe(rollback)
    expect(await conceptBalance('UNCLASSIFIED_CHARGES')).toBe(0n)
  })
})
