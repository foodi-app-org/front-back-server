/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = '11000000-0000-4000-8000-000000000041'
const actor = { id: '21000000-0000-4000-8000-000000000041', storeId: STORE }
const other = { id: '21000000-0000-4000-8000-000000000042', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(180_000)

const purchases = () => require('../interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const cash = (who = actor) => require('@modules/cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(who)
const context = (who = actor) => ({ restaurant: STORE, User: { id: who.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })
const call = async (operation: string, args: Record<string, unknown>, who = actor) => await purchases().Mutation[operation](null, args, context(who))
const ask = async (operation: string, args: Record<string, unknown>, who = actor) => await purchases().Query[operation](null, args, context(who))

/** Pago a proveedor con diferencia de efectivo: caja, cartera y diario deben contar lo mismo en cada paso. */
describe('Liquidación con proveedores — integración SQLite', () => {
  let sequence = 0
  let method: { payId: string }
  const key = (): string => `settle-key-${String(++sequence).padStart(4, '0')}`
  const t = (name: string) => `\`${sandbox.db.tenant}.${name}\``
  const sql = async <T>(text: string, replacements: Record<string, unknown> = {}) => await sandbox.db.connect().query(text, { replacements, type: 'SELECT' }) as T[]
  const count = async (table: string): Promise<number> => Number((await sql<{ n: number }>(`SELECT COUNT("id") AS "n" FROM ${t(table)}`))[0].n)
  const footprint = async () => [await count('journal_entries'), await count('cash_movements'), await count('supplier_payments'), await count('supplier_payment_applications')]
  /** Débito − crédito en centavos por cuenta. */
  const balances = async (): Promise<Record<string, number>> => Object.fromEntries((await sql<{ code: string, net: number }>(
    `SELECT a."code" AS "code", SUM(l."debitMinor" - l."creditMinor") AS "net" FROM ${t('journal_entry_lines')} l JOIN ${t('accounting_accounts')} a ON a."id" = l."accountId" GROUP BY a."code"`)).map(row => [row.code, Number(row.net)]))
  const moved = (before: Record<string, number>, after: Record<string, number>) => Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])]
    .map(code => [code, (after[code] ?? 0) - (before[code] ?? 0)] as const).filter(([, net]) => net !== 0))
  const newSupplier = async (docNumber: string): Promise<string> => (await parties().Mutation.createThirdParty(null, {
    input: { kind: 'NATURAL', docType: 'CC', docNumber, name: `Proveedor ${docNumber}`, isSupplier: true, isCustomer: false, paymentTermDays: 30 },
    profile: { vatResponsible: true, incResponsible: false, largeTaxpayer: false, selfWithholder: false, simpleRegime: false, invoicingObligation: true, validFrom: '2026-01-01' }
  }, context())).thirdParty.id
  const invoiceOf = async (thirdPartyId: string, number: string, unitPrice: string, tax = false): Promise<string> => {
    const product = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: number, pCode: number, ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
    const { receipt } = await call('receiveGoods', { idempotencyKey: key(), input: { thirdPartyId, lines: [{ unitType: 'PRODUCT', unitId: product, qty: 1, unitCost: unitPrice }] } })
    const result = await call('registerSupplierInvoice', { idempotencyKey: key(), input: {
      thirdPartyId, docKind: 'ELECTRONIC_INVOICE', docNumber: number, issueDate: '2026-12-01',
      lines: [{ receiptLineId: receipt.lines[0].id, qty: 1, unitPrice, ...(tax ? { taxCode: 'IVA_19', destination: 'TAXED' } : {}) }]
    } })

    expect(result).toMatchObject({ success: true })

    return result.invoice.id
  }
  const balanceOf = async (id: string): Promise<string> => (await ask('supplierInvoice', { id })).invoice.balance
  const openBox = async (code: string, bills = 10, who = actor): Promise<string> => {
    const register = await cash().operations.saveRegister({ code, name: code, defaultFloat: '500000.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })

    return (await cash(who).operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: bills }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: key(), selectedPaymentMethodIds: [method.payId] })).id
  }
  const box = async (id: string) => await cash().operations.getSession(id)
  const payables = async (thirdPartyId: string) => (await ask('supplierPayables', { thirdPartyId })).items[0]
  /** Proveedor con las dos facturas del caso: 4.760 (con IVA) y 100.000. */
  const debtor = async (docNumber: string) => {
    const id = await newSupplier(docNumber)
    const small = await invoiceOf(id, `${docNumber}-6`, '4000', true)
    const big = await invoiceOf(id, `${docNumber}-7`, '100000')

    return { id, small, big, all: [{ invoiceId: small, amount: '4760' }, { invoiceId: big, amount: '100000' }] }
  }
  const pay = async (input: Record<string, unknown>, idempotencyKey = key(), who = actor) => await call('paySupplier', { idempotencyKey, input }, who)

  beforeAll(async () => {
    await sandbox.setup()
    method = (await cash().financialMethodReader.findAll(STORE)).find((x: { financialKind: string }) => x.financialKind === 'CASH')
  })
  afterAll(async () => { await sandbox.teardown() })

  it('la consulta previa muestra deuda, efectivo posible y diferencia sin escribir nada; ajena o cerrada se rechaza', async () => {
    const supplier = await debtor('9001')
    const session = await openBox('S1')
    const before = await footprint()
    const { quote } = await ask('supplierSettlementQuote', { thirdPartyId: supplier.id, sessionId: session, amount: '104760' })

    expect(quote).toMatchObject({ debt: '104760.00', cashUnit: '50.00', representable: false, difference: '10.00' })
    expect(quote.options.map((item: Record<string, unknown>) => [item.kind, item.available, item.cash, item.bank, item.pending, item.advance])).toEqual([
      ['MIXED', true, '104750.00', '10.00', '0.00', '0.00'],
      ['TRANSFER', true, '0.00', '104760.00', '0.00', '0.00'],
      ['ROUND_DOWN', true, '104750.00', '0.00', '10.00', '0.00'],
      ['ROUND_UP', true, '104800.00', '0.00', '0.00', '40.00'],
      ['ADJUSTMENT', false, '104750.00', '0.00', '10.00', '0.00']
    ])
    expect(await ask('supplierSettlementQuote', { thirdPartyId: supplier.id, sessionId: session, amount: '104760' }, other)).toMatchObject({ success: false, code: 'SESSION_OPERATOR_MISMATCH' })
    expect(await ask('supplierSettlementQuote', { thirdPartyId: supplier.id, sessionId: 'no-existe', amount: '1' })).toMatchObject({ success: false, code: 'PURCHASE_PAYMENT_SESSION_REQUIRED' })
    expect(await footprint()).toEqual(before)
  })

  it('efectivo no representable: el rechazo dice los valores posibles y no deja rastro', async () => {
    const supplier = await debtor('9002')
    const session = await openBox('S2')
    const before = [await footprint(), await balances()]
    const refused = await pay({ thirdPartyId: supplier.id, method: 'CASH', amount: '104760', sessionId: session, applications: supplier.all })

    expect(refused).toMatchObject({ success: false, code: 'CASH_NOT_REPRESENTABLE' })
    expect(refused.message.replace(/\s/g, ' ')).toBe('En efectivo solo se pueden mover múltiplos de $ 50. Los valores más cercanos son $ 104.750 y $ 104.800.')
    expect([await footprint(), await balances()]).toEqual(before)
    expect([await balanceOf(supplier.small), await balanceOf(supplier.big)]).toEqual(['4760.00', '100000.00'])
  })

  it('superior: sin reconocer el anticipo se rechaza; reconocido queda en 1330 por su valor exacto y con motivo', async () => {
    const supplier = await debtor('9003')
    const session = await openBox('S3')
    const base = { thirdPartyId: supplier.id, method: 'CASH', amount: '104800', sessionId: session, reference: 'Recibo 15', applications: supplier.all }
    const before = [await footprint(), await balances()] as const

    expect(await pay(base)).toMatchObject({ success: false, code: 'PURCHASE_PAYMENT_SURPLUS_UNRESOLVED' })
    expect(await pay({ ...base, advance: { amount: '39', reason: 'x' } })).toMatchObject({ success: false, code: 'PURCHASE_ADVANCE_MISMATCH' })
    expect(await pay({ ...base, advance: { amount: '40', reason: '  ' } })).toMatchObject({ success: false, code: 'PURCHASE_REASON_REQUIRED' })
    expect([await footprint(), await balances()]).toEqual(before)

    const paid = await pay({ ...base, advance: { amount: '40', reason: 'No había cambio; lo descuenta en la próxima factura' } })

    expect(paid).toMatchObject({ success: true, payment: { amount: '104800.00', applied: '104760.00', unapplied: '40.00' }, payments: [{ method: 'CASH' }] })
    expect(moved(before[1], await balances())).toEqual({ 1105: -10480000, 2205: 10476000, 1330: 4000 })
    expect((await box(session)).expectedBalanceMinor).toBe(String(50000000 - 10480000))
    expect(await payables(supplier.id)).toMatchObject({ openInvoices: '0.00', advances: '40.00', ledgerPayable: '0.00', ledgerAdvances: '40.00', reconciled: true })
    expect((await ask('supplierPaymentSettlement', { paymentId: paid.payment.id })).settlement).toMatchObject({
      resolution: 'ADVANCE', debt: '104760.00', cash: '104800.00', bank: '0.00', applied: '104760.00', pending: '0.00', advance: '40.00', advanceReason: 'No había cambio; lo descuenta en la próxima factura', createdBy: actor.id
    })
  })

  it('inferior: lo que falta queda debiéndose; ni anticipo, ni ingreso, ni gasto', async () => {
    const supplier = await debtor('9004')
    const session = await openBox('S4')
    const before = await balances()
    const paid = await pay({ thirdPartyId: supplier.id, method: 'CASH', amount: '104750', sessionId: session, applications: [{ invoiceId: supplier.small, amount: '4760' }, { invoiceId: supplier.big, amount: '99990' }] })

    expect(paid).toMatchObject({ success: true, payment: { unapplied: '0.00' } })
    expect(moved(before, await balances())).toEqual({ 1105: -10475000, 2205: 10475000 })
    expect([await balanceOf(supplier.small), await balanceOf(supplier.big)]).toEqual(['0.00', '10.00'])
    expect(await payables(supplier.id)).toMatchObject({ openInvoices: '10.00', advances: '0.00', reconciled: true })
    expect((await ask('supplierPaymentSettlement', { paymentId: paid.payment.id })).settlement).toMatchObject({ resolution: 'PARTIAL', debt: '104760.00', pending: '10.00', advance: '0.00', advanceReason: null })
    // Los 10 pendientes se terminan de pagar por transferencia: exacto.
    const rest = await pay({ thirdPartyId: supplier.id, method: 'BANK', amount: '10', applications: [{ invoiceId: supplier.big, amount: '10' }] })

    expect((await ask('supplierPaymentSettlement', { paymentId: rest.payment.id })).settlement).toMatchObject({ resolution: 'EXACT', debt: '10.00', pending: '0.00' })
    expect(await balanceOf(supplier.big)).toBe('0.00')
  })

  it('mixto: una operación, dos medios; repetir la clave no duplica y anular cualquiera de las partes las deshace juntas', async () => {
    const supplier = await debtor('9005')
    const session = await openBox('S5')
    const before = [await footprint(), await balances()] as const
    const input = { thirdPartyId: supplier.id, method: 'MIXED', amount: '104760', cashAmount: '104750', sessionId: session, reference: 'Recibo 1', bankReference: 'TRF 9', applications: supplier.all }

    expect(await pay({ ...input, cashAmount: '104760' })).toMatchObject({ success: false, code: 'PURCHASE_MIXED_SPLIT_INVALID' })
    expect(await pay({ ...input, cashAmount: '104755' })).toMatchObject({ success: false, code: 'CASH_NOT_REPRESENTABLE' })
    expect(await pay({ ...input, amount: '104800', advance: { amount: '40', reason: 'x' } })).toMatchObject({ success: false, code: 'PURCHASE_MIXED_ONLY_INVOICES' })
    expect(await pay({ ...input, method: 'BANK' })).toMatchObject({ success: false, code: 'PURCHASE_MIXED_SPLIT_INVALID' })
    expect([await footprint(), await balances()]).toEqual(before)

    const same = key()
    const results = await Promise.all([pay(input, same), pay(input, same)])
    const again = await pay(input, same)

    for (const result of [...results, again].filter(item => item.success)) {
      expect(result.payments.map((item: Record<string, unknown>) => [item.method, item.amount, item.unapplied, item.reference])).toEqual([['CASH', '104750.00', '0.00', 'Recibo 1'], ['BANK', '10.00', '0.00', 'TRF 9']])
    }
    expect(again.success).toBe(true)
    expect(await pay({ ...input, cashAmount: '104700' }, same)).toMatchObject({ success: false, code: 'PURCHASE_IDEMPOTENCY_CONFLICT' })
    const [entries, movements, payments, applications] = await footprint()

    expect([entries - before[0][0], movements - before[0][1], payments - before[0][2], applications - before[0][3]]).toEqual([3, 1, 2, 3])
    expect(moved(before[1], await balances())).toEqual({ 1105: -10475000, 111005: -1000, 2205: 10476000 })
    expect(await payables(supplier.id) ?? { openInvoices: '0.00' }).toMatchObject({ openInvoices: '0.00' })
    const bank = again.payments[1].id

    expect((await ask('supplierPaymentSettlement', { paymentId: bank })).settlement).toMatchObject({ resolution: 'MIXED', debt: '104760.00', cash: '104750.00', bank: '10.00', applied: '104760.00', pending: '0.00', advance: '0.00' })

    // Quien no abrió la caja no puede devolver el efectivo: tampoco se deshace la transferencia.
    expect(await call('voidSupplierPayment', { id: bank, reason: 'Error' }, other)).toMatchObject({ success: false, code: 'SESSION_OPERATOR_MISMATCH' })
    expect(await balanceOf(supplier.big)).toBe('0.00')
    expect(await call('voidSupplierPayment', { id: bank, reason: 'Error' })).toMatchObject({ success: true, cashReturned: true, payment: { status: 'VOIDED' } })
    expect(moved(before[1], await balances())).toEqual({})
    expect([await balanceOf(supplier.small), await balanceOf(supplier.big), (await box(session)).expectedBalanceMinor]).toEqual(['4760.00', '100000.00', '50000000'])
    const { settlement } = await ask('supplierPaymentSettlement', { paymentId: bank })

    expect(settlement.payments.map((item: Record<string, unknown>) => item.status)).toEqual(['VOIDED', 'VOIDED'])
    // La foto de cómo se liquidó no cambia al anular.
    expect(settlement).toMatchObject({ applied: '104760.00', pending: '0.00', advance: '0.00' })
    expect(await call('voidSupplierPayment', { id: again.payments[0].id, reason: 'x' })).toMatchObject({ success: false, code: 'PURCHASE_PAYMENT_VOIDED' })
  })

  it('un fallo en la segunda parte (saldo de factura) deshace también el efectivo', async () => {
    const supplier = await debtor('9006')
    const session = await openBox('S6')

    expect((await pay({ thirdPartyId: supplier.id, method: 'BANK', amount: '1000', applications: [{ invoiceId: supplier.big, amount: '1000' }] })).success).toBe(true)
    const before = [await footprint(), await balances()]

    expect(await pay({ thirdPartyId: supplier.id, method: 'MIXED', amount: '104760', cashAmount: '104750', sessionId: session, applications: supplier.all })).toMatchObject({ success: false, code: 'PURCHASE_PAYMENT_EXCEEDS_BALANCE' })
    expect([await footprint(), await balances()]).toEqual(before)
    expect((await box(session)).expectedBalanceMinor).toBe('50000000')
  })

  it('cierre de caja: el arqueo cuadra con lo entregado de verdad y la caja contable con la física', async () => {
    const supplier = await debtor('9007')
    const session = await openBox('S7', 4)
    const before = await balances()

    expect((await pay({ thirdPartyId: supplier.id, method: 'MIXED', amount: '104760', cashAmount: '104750', sessionId: session, applications: supplier.all })).success).toBe(true)
    expect((await box(session)).expectedBalanceMinor).toBe('9525000')
    await cash().operations.begin(session, (await box(session)).version)
    // 200.000 − 104.750 = 95.250 en billetes y monedas que existen.
    await cash().operations.count({ sessionId: session, phase: 'CLOSING', version: (await box(session)).version, idempotencyKey: key(), details: [
      { denominationMinor: '5000000', quantity: 1 }, { denominationMinor: '2000000', quantity: 2 }, { denominationMinor: '500000', quantity: 1 }, { denominationMinor: '20000', quantity: 1 }, { denominationMinor: '5000', quantity: 1 }
    ] })
    const closed = await cash().operations.finalize({ sessionId: session, version: (await box(session)).version, retained: '95250.00', confirmedTransfer: false, idempotencyKey: key() })

    expect(closed).toMatchObject({ status: 'CLOSED', varianceMinor: '0' })
    expect(moved(before, await balances())).toEqual({ 1105: -10475000, 111005: -1000, 2205: 10476000 })
  })

  it('diagnóstico contable del comercio: ningún pago sin asiento, duplicado ni con tercero equivocado', async () => {
    const report = await require('@modules/accounting/infrastructure/accounting-integrity').runAccountingDiagnostics(sandbox.db.connect(), { schema: sandbox.db.tenant, idStore: STORE })

    expect(report.checks.length).toBeGreaterThan(5)
    expect(report.checks.filter((item: { key: string, status: string }) => item.status !== 'OK' && item.key !== 'bankNegative')).toEqual([])
  })
})
