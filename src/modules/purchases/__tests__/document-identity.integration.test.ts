/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Cuándo dos documentos del proveedor son el mismo, y qué ve cada quien: identidad en facturas, notas crédito y gastos,
 * anulación cuando la caja ya devolvió el efectivo, saldos sin permiso y orden cancelada después de recibir.
 */
const STORE = '13000000-0000-4000-8000-000000000041'
const actor = { id: '23000000-0000-4000-8000-000000000041', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(180_000)

const purchases = () => require('../interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const expenses = () => require('@modules/expenses/interfaces/graphql/resolvers/expenses.resolver').expensesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const cash = () => require('@modules/cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(actor)
const context = (permissions?: Record<string, string[]>, isOwner = false) => ({
  restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) },
  ...(permissions ? { access: { idStore: STORE, isOwner, eId: null, role: null, permissions } } : {})
})
const buy = async (operation: string, args: Record<string, unknown>) => await purchases().Mutation[operation](null, args, context())
const spend = async (operation: string, args: Record<string, unknown>) => await expenses().Mutation[operation](null, args, context())
const CUFE_A = 'a'.repeat(96)
const CUFE_B = 'b'.repeat(96)
const CUFE_C = 'c'.repeat(96)

describe('Identidad del documento del proveedor — integración SQLite', () => {
  let sequence = 0
  let methodId: string
  const key = (): string => `doc-key-${String(++sequence).padStart(4, '0')}`
  const t = (name: string) => `\`${sandbox.db.tenant}.${name}\``
  const count = async (table: string): Promise<number> => Number((await sandbox.db.connect().query(`SELECT COUNT("id") AS "n" FROM ${t(table)}`, { type: 'SELECT' }) as Array<{ n: number }>)[0].n)
  const invoices = () => sandbox.db.models.SupplierInvoice.schema(sandbox.db.tenant)
  const input = (docNumber: string) => ({ kind: 'NATURAL', docType: 'CC', docNumber, name: `Proveedor ${docNumber}`, isSupplier: true, isCustomer: false, paymentTermDays: 30 })
  const newSupplier = async (docNumber: string): Promise<string> => (await parties().Mutation.createThirdParty(null, {
    input: input(docNumber), profile: { vatResponsible: true, incResponsible: false, largeTaxpayer: false, selfWithholder: false, simpleRegime: false, invoicingObligation: true, validFrom: '2026-01-01' }
  }, context())).thirdParty.id
  const newProduct = async (name: string): Promise<string> => String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: name, pCode: name, ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
  const receive = async (thirdPartyId: string, qty: number): Promise<string> => (await buy('receiveGoods', { idempotencyKey: key(), input: { thirdPartyId, lines: [{ unitType: 'PRODUCT', unitId: await newProduct(key()), qty, unitCost: '1000' }] } })).receipt.lines[0].id
  const invoice = async (thirdPartyId: string, receiptLineId: string, docPrefix: string, docNumber: string, cufe?: string) => await buy('registerSupplierInvoice', { idempotencyKey: key(), input: {
    thirdPartyId, docKind: 'ELECTRONIC_INVOICE', docPrefix, docNumber, issueDate: '2026-12-01', lines: [{ receiptLineId, qty: 1, unitPrice: '1000' }], ...(cufe ? { cufe } : {})
  } })
  const debt = async (thirdPartyId: string) => (await purchases().Query.supplierPayables(null, { thirdPartyId }, context())).items[0]
  const openBox = async (code: string): Promise<string> => {
    const register = await cash().operations.saveRegister({ code, name: code, defaultFloat: '50000.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })

    return (await cash().operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 1 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: key(), selectedPaymentMethodIds: [methodId] })).id
  }
  const cashOf = async (id: string) => Number((await cash().operations.getSession(id)).expectedBalanceMinor)

  beforeAll(async () => {
    await sandbox.setup()
    methodId = (await cash().financialMethodReader.findAll(STORE)).find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
  })
  afterAll(async () => { await sandbox.teardown() })

  it('factura: SE+125 y SE1+25 son dos documentos y se deben los dos; cada uno sigue siendo único', async () => {
    const supplier = await newSupplier('1001')
    const line = await receive(supplier, 10)
    const first = await invoice(supplier, line, 'SE', '125')
    const second = await invoice(supplier, line, 'SE1', '25')

    expect([first.success, second.success]).toEqual([true, true])
    expect(await debt(supplier)).toMatchObject({ openInvoices: '2000.00', ledgerPayable: '2000.00', reconciled: true })
    const total = await count('journal_entries')

    for (const [prefix, number] of [['SE', '125'], ['se', '1-25'], ['SE1', '25'], ['', 'SE-125'], ['', 'SE1-25'], ['', 'SE125']]) {
      expect(await invoice(supplier, line, prefix, number)).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_DUPLICATE' })
    }
    expect(await count('journal_entries')).toBe(total)
    // Anular una libera solo esa.
    expect(await buy('voidSupplierInvoice', { id: second.invoice.id, reason: 'Error' })).toMatchObject({ success: true, code: null })
    expect(await invoice(supplier, line, 'SE', '125')).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_DUPLICATE' })
    expect(await invoice(supplier, line, 'SE1', '25')).toMatchObject({ success: true, code: null })
  })

  it('factura: el mismo número con otro CUFE (mal copiado) se rechaza y la deuda no se duplica; un CUFE repetido también', async () => {
    const supplier = await newSupplier('1002')
    const line = await receive(supplier, 10)

    expect((await invoice(supplier, line, 'FE', '900', CUFE_A)).success).toBe(true)
    for (const cufe of [CUFE_B, CUFE_C]) expect(await invoice(supplier, line, 'FE', '900', cufe)).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_DUPLICATE' })
    expect(await invoice(supplier, line, 'FE', '900')).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_DUPLICATE' })
    expect(await invoice(supplier, line, '', 'FE900', CUFE_B.toUpperCase())).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_DUPLICATE' })
    expect(await invoice(supplier, line, 'ZZ', '1', CUFE_A)).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_DUPLICATE', message: expect.stringContaining('CUFE') })
    expect((await debt(supplier)).openInvoices).toBe('1000.00')
  })

  it.each([['separada', (tp: string) => `${tp}|SE|125`], ['por etiqueta', (tp: string) => `${tp}||SE125`]])('factura guardada con la clave %s: se reconoce y no estorba a la legítima', async (_name, oldKey) => {
    const supplier = await newSupplier(`20${++sequence}`)
    const line = await receive(supplier, 5)
    const old = await invoice(supplier, line, 'SE', '125')

    await invoices().update({ docKey: oldKey(supplier) }, { where: { id: old.invoice.id } })
    expect(await invoice(supplier, line, '', 'SE125')).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_DUPLICATE' })
    expect((await invoice(supplier, line, 'SE1', '25')).success).toBe(true)
  })

  it('nota crédito: SE-125 y SE1-25 son dos; SE125 repite', async () => {
    const supplier = await newSupplier('1004')
    const { invoice: bill } = await invoice(supplier, await receive(supplier, 10), 'F', '1')
    const note = (docNumber: string) => buy('registerSupplierCreditNote', { idempotencyKey: key(), input: { invoiceId: bill.id, docNumber, issueDate: '2026-12-02', reason: 'Rebaja', lines: [{ invoiceLineId: bill.lines[0].id, qty: 0, base: '100' }] } })

    expect((await note('SE-125')).success).toBe(true)
    expect((await note('SE1-25')).success).toBe(true)
    for (const repeated of ['SE125', 'se-125', 'SE1-25']) expect(await note(repeated)).toMatchObject({ success: false, code: 'PURCHASE_CREDIT_NOTE_DUPLICATE' })
    expect((await debt(supplier)).openInvoices).toBe('800.00')
  })

  it('gasto: SE+125 y SE1+25 son dos; el prefijo pegado repite; anular libera solo el suyo', async () => {
    const supplier = await newSupplier('1005')
    const register = (docPrefix: string, docNumber: string) => spend('registerExpense', { idempotencyKey: key(), input: { docKind: 'ELECTRONIC_INVOICE', docPrefix, docNumber, issueDate: '2026-12-01', paymentMode: 'BANK', thirdPartyId: supplier, lines: [{ categoryKey: 'OTHER', description: 'x', amount: '100' }] } })
    const first = await register('SE', '125')

    expect(first.success).toBe(true)
    expect((await register('SE1', '25')).success).toBe(true)
    for (const [prefix, number] of [['', 'SE125'], ['se', '125'], ['SE1', '25']]) expect(await register(prefix, number)).toMatchObject({ success: false, code: 'EXPENSE_DOCUMENT_DUPLICATE' })
    expect((await spend('voidExpense', { id: first.expense.id, reason: 'Error' })).success).toBe(true)
    expect(await register('SE1', '25')).toMatchObject({ success: false, code: 'EXPENSE_DOCUMENT_DUPLICATE' })
    expect((await register('SE', '125')).success).toBe(true)
  })

  it('la orden recibida mientras otra persona la tenía en pantalla ya no se cancela', async () => {
    const supplier = await newSupplier('1006')
    const unitId = await newProduct('Orden')
    const { order } = await buy('createPurchaseOrder', { idempotencyKey: key(), input: { thirdPartyId: supplier, lines: [{ unitType: 'PRODUCT', unitId, qty: 5, unitPrice: '1000' }] } })

    expect((await buy('approvePurchaseOrder', { id: order.id })).success).toBe(true)
    expect((await buy('receiveGoods', { idempotencyKey: key(), input: { thirdPartyId: supplier, purchaseOrderId: order.id, lines: [{ purchaseOrderLineId: order.lines[0].id, unitType: 'PRODUCT', unitId, qty: 2, unitCost: '1000' }] } })).success).toBe(true)
    const total = await count('journal_entries')

    expect(await buy('cancelPurchaseOrder', { id: order.id, reason: 'Ya no' })).toMatchObject({ success: false, code: 'PURCHASE_ORDER_INVALID_STATUS' })
    expect((await purchases().Query.purchaseOrder(null, { id: order.id }, context())).order).toMatchObject({ status: 'PARTIALLY_RECEIVED' })
    const product = await sandbox.db.models.Product.schema(sandbox.db.tenant).findOne({ attributes: ['stock'], where: { pId: unitId }, raw: true }) as unknown as { stock: number }

    expect([Number(product.stock), await count('journal_entries')]).toEqual([2, total])
  })

  it('archivar o quitar el proveedor con deuda: el valor solo lo ve quien puede leer compras o finanzas', async () => {
    const supplier = await newSupplier('1007')

    await invoice(supplier, await receive(supplier, 1), 'F', '7')
    await buy('paySupplier', { idempotencyKey: key(), input: { thirdPartyId: supplier, method: 'BANK', amount: '321', advance: { amount: '321', reason: 'Anticipo acordado' } } })
    const run = async (permissions?: Record<string, string[]>, isOwner = false): Promise<string[]> => {
      const archived = await parties().Mutation.archiveThirdParty(null, { id: supplier }, context(permissions, isOwner))
      const edited = await parties().Mutation.updateThirdParty(null, { id: supplier, input: { ...input('1007'), isSupplier: false, isCustomer: true } }, context(permissions, isOwner))

      expect([archived.code, edited.code]).toEqual(['THIRD_PARTY_HAS_PENDING', 'THIRD_PARTY_SUPPLIER_IN_USE'])

      return [archived.message, edited.message]
    }

    for (const message of await run({ suppliers: ['read', 'update', 'delete'] })) {
      expect(message).toContain('1 documento(s) por pagar')
      expect(message).toContain('anticipos sin aplicar')
      expect(message).not.toMatch(/1000|321/)
    }
    const readers: Array<Record<string, string[]>> = [{ suppliers: ['delete'], purchases: ['read'] }, { suppliers: ['delete'], finance: ['read'] }]

    for (const permissions of readers) for (const message of await run(permissions)) expect(message).toMatch(/1000\.00.*321\.00/)
    for (const message of await run({}, true)) expect(message).toMatch(/1000\.00/)
  })

  it('pago a proveedor: la respuesta dice si el efectivo entró ahora o si la caja ya lo había devuelto', async () => {
    const supplier = await newSupplier('1008')
    const session = await openBox('K6')
    const pay = async (method: string) => (await buy('paySupplier', { idempotencyKey: key(), input: { thirdPartyId: supplier, method, amount: '5000', advance: { amount: '5000', reason: 'Anticipo acordado' }, ...(method === 'CASH' ? { sessionId: session } : {}) } })).payment.id as string
    const voidIt = (id: string) => buy('voidSupplierPayment', { id, reason: 'Error' })

    expect(await voidIt(await pay('BANK'))).toMatchObject({ success: true, cashReturned: null })
    expect(await voidIt(await pay('CASH'))).toMatchObject({ success: true, cashReturned: true })
    expect(await cashOf(session)).toBe(5_000_000)
    const old = await pay('CASH')
    const movement = (await cash().operations.movements(session)).filter((row: { type: string }) => row.type === 'SUPPLIER_PAYMENT').pop()
    // Reverso que la propia caja hizo antes de que el documento lo impidiera (dato de versiones anteriores).
    const { returnDocumentCash } = require('@modules/cash_management/application/use-cases/return-document-cash')
    const { SequelizeCashRepository } = require('@modules/cash_management/infrastructure/repositories/sequelize-cash.repository')

    await new SequelizeCashRepository(STORE).transaction(async (tx: unknown) => await returnDocumentCash(tx, actor, { movementId: movement.id, amountMinor: '500000', originalSessionId: session, reason: 'Desde la caja', reference: null, idempotencyKey: key() }, 'a'.repeat(64)))
    expect(await cashOf(session)).toBe(5_000_000)
    expect(await voidIt(old)).toMatchObject({ success: true, cashReturned: false })
    expect(await cashOf(session)).toBe(5_000_000)
  })

  it('gasto: el pago anulado sigue a la vista con su motivo y no cuenta en lo pagado', async () => {
    const supplier = await newSupplier('1009')
    const session = await openBox('K6-G')
    const { expense } = await spend('registerExpense', { idempotencyKey: key(), input: { docKind: 'ELECTRONIC_INVOICE', docNumber: 'G9', issueDate: '2026-12-01', paymentMode: 'CREDIT', thirdPartyId: supplier, lines: [{ categoryKey: 'OTHER', description: 'x', amount: '9000' }] } })

    expect(expense.voidedPayments).toEqual([])
    const { expense: paid } = await spend('payExpense', { idempotencyKey: key(), expenseId: expense.id, input: { method: 'CASH', sessionId: session, amount: '4000' } })
    const target = paid.payments[0]
    const result = await spend('voidExpense', { id: expense.id, paymentId: target.id, reason: 'Se pagó: dos veces' })
    const voided = [{ id: target.id, number: target.number, method: 'CASH', amount: '4000.00', voidReason: 'Se pagó: dos veces' }]

    expect(result).toMatchObject({ success: true, cashReturned: true, expense: { paid: '0.00', balance: '9000.00', payments: [], voidedPayments: voided } })
    expect((await expenses().Query.expense(null, { id: expense.id }, context())).expense).toMatchObject({ payments: [], voidedPayments: voided })
    expect(await cashOf(session)).toBe(5_000_000)
    // Repetir no afirma que entró dinero otra vez.
    expect(await spend('voidExpense', { id: expense.id, paymentId: target.id, reason: 'Se pagó: dos veces' })).toMatchObject({ success: true, cashReturned: null })
  })
})
