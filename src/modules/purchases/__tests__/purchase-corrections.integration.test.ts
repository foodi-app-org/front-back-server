/** @jest-environment node */
import { bogotaDate } from '@modules/third_parties/domain/third-party'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = '11000000-0000-4000-8000-000000000031'
const actor = { id: '21000000-0000-4000-8000-000000000031', storeId: STORE }
const other = { id: '21000000-0000-4000-8000-000000000032', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(180_000)

const purchases = () => require('../interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const cash = (who = actor) => require('@modules/cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(who)
const context = (who = actor) => ({ restaurant: STORE, User: { id: who.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })
const call = async (operation: string, args: Record<string, unknown>, who = actor) => await purchases().Mutation[operation](null, args, context(who))
const party = async (operation: string, args: Record<string, unknown>) => await parties().Mutation[operation](null, args, context())
const flags = { vatResponsible: true, incResponsible: false, largeTaxpayer: false, selfWithholder: false, simpleRegime: false, invoicingObligation: true }

/** Correcciones de compras: anular, repetir, cambiar entre dos personas y archivar. Afirma saldos, existencias y asientos. */
describe('Correcciones de compras — integración SQLite', () => {
  let sequence = 0
  let method: { payId: string }
  const key = (): string => `corr-key-${String(++sequence).padStart(4, '0')}`
  const t = (name: string) => `\`${sandbox.db.tenant}.${name}\``
  const sql = async <T>(text: string, replacements: Record<string, unknown> = {}) => await sandbox.db.connect().query(text, { replacements, type: 'SELECT' }) as T[]
  const entries = async (): Promise<number> => Number((await sql<{ n: number }>(`SELECT COUNT("id") AS "n" FROM ${t('journal_entries')}`))[0].n)
  /** Débito − crédito en centavos por cuenta. */
  const balances = async (): Promise<Record<string, number>> => Object.fromEntries((await sql<{ code: string, net: number }>(
    `SELECT a."code" AS "code", SUM(l."debitMinor" - l."creditMinor") AS "net" FROM ${t('journal_entry_lines')} l JOIN ${t('accounting_accounts')} a ON a."id" = l."accountId" GROUP BY a."code"`)).map(row => [row.code, Number(row.net)]))
  const stockOf = async (id: string): Promise<number> => Number((await sandbox.db.models.Product.schema(sandbox.db.tenant).findOne({ attributes: ['stock'], where: { pId: id }, raw: true }) as unknown as { stock: number }).stock)
  const newSupplier = async (docNumber: string, extra: Record<string, unknown> = {}): Promise<{ id: string, updatedAt: string }> => (await party('createThirdParty', {
    input: { ...supplierInput(docNumber), ...extra }, profile: { ...flags, validFrom: '2026-01-01' }
  })).thirdParty
  const supplierInput = (docNumber: string) => ({ kind: 'NATURAL', docType: 'CC', docNumber, name: `Proveedor ${docNumber}`, isSupplier: true, isCustomer: false, paymentTermDays: 30 })
  const newProduct = async (name: string): Promise<string> => String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: name, pCode: name, ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
  const receive = async (thirdPartyId: string, unitId: string, qty: number, unitCost = '1000') => {
    const result = await call('receiveGoods', { idempotencyKey: key(), input: { thirdPartyId, lines: [{ unitType: 'PRODUCT', unitId, qty, unitCost }] } })

    expect(result.success).toBe(true)

    return result.receipt.lines[0].id as string
  }
  const invoiceArgs = (thirdPartyId: string, receiptLineId: string, docPrefix: string, docNumber: string, extra: Record<string, unknown> = {}) => ({ idempotencyKey: key(), input: {
    thirdPartyId, docKind: 'ELECTRONIC_INVOICE', docPrefix, docNumber, issueDate: '2026-12-01', lines: [{ receiptLineId, qty: 1, unitPrice: '1000' }], ...extra
  } })
  const invoiceOf = async (thirdPartyId: string, number: string, qty: number) => {
    const receiptLineId = await receive(thirdPartyId, await newProduct(`P-${number}`), qty)
    const result = await call('registerSupplierInvoice', invoiceArgs(thirdPartyId, receiptLineId, '', number, { lines: [{ receiptLineId, qty, unitPrice: '1000' }] }))

    expect(result.success).toBe(true)

    return result.invoice as { id: string, number: number, lines: Array<{ id: string }> }
  }
  const invoiceBalance = async (id: string): Promise<string> => (await purchases().Query.supplierInvoice(null, { id }, context())).invoice.balance
  const openBox = async (code: string, who = actor): Promise<string> => {
    const register = await cash().operations.saveRegister({ code, name: code, defaultFloat: '50000.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })

    return (await cash(who).operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 1 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: key(), selectedPaymentMethodIds: [method.payId] })).id
  }
  const box = async (id: string) => await cash().operations.getSession(id)
  /** Cierra con arqueo exacto de 45.000 (50.000 de base − 5.000 pagados). */
  const closeBox = async (id: string) => {
    await cash().operations.begin(id, (await box(id)).version)
    await cash().operations.count({ sessionId: id, phase: 'CLOSING', version: (await box(id)).version, details: [{ denominationMinor: '2000000', quantity: 2 }, { denominationMinor: '500000', quantity: 1 }], idempotencyKey: key() })
    await cash().operations.finalize({ sessionId: id, version: (await box(id)).version, retained: '45000.00', confirmedTransfer: false, idempotencyKey: key() })
  }
  const payables = async (thirdPartyId: string) => (await purchases().Query.supplierPayables(null, { thirdPartyId }, context())).items[0]

  beforeAll(async () => {
    await sandbox.setup()
    method = (await cash().financialMethodReader.findAll(STORE)).find((x: { financialKind: string }) => x.financialKind === 'CASH')
  })
  afterAll(async () => { await sandbox.teardown() })

  describe('efectivo de un pago a proveedor', () => {
    it('la caja no revierte el pago: ni efectivo, ni factura, ni asiento cambian, y el pago se anula después', async () => {
      const supplier = await newSupplier('1001')
      const invoice = await invoiceOf(supplier.id, 'C1', 10)
      const sessionId = await openBox('C1')
      const { payment } = await call('paySupplier', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, method: 'CASH', amount: '5000', sessionId, applications: [{ invoiceId: invoice.id, amount: '5000' }] } })
      const [movement] = await cash().operations.movements(sessionId)
      const { cashManagementResolvers } = require('@modules/cash_management/interfaces/graphql/resolvers/cash.resolver')

      expect(cashManagementResolvers.CashMovementView.sourceDocument(movement)).toBe('SUPPLIER_PAYMENT')
      const count = await entries()

      await expect(cash().operations.reverse({ sessionId, movementId: movement.id, reason: 'error', idempotencyKey: key() }))
        .rejects.toMatchObject({ code: 'CASH_MOVEMENT_HAS_DOCUMENT', message: expect.stringContaining('Cuentas por pagar') })
      expect((await box(sessionId)).expectedBalanceMinor).toBe('4500000')
      expect(await invoiceBalance(invoice.id)).toBe('5000.00')
      expect(await entries()).toBe(count)

      expect(await call('voidSupplierPayment', { id: payment.id, reason: 'Pago errado' })).toMatchObject({ success: true, payment: { status: 'VOIDED' } })
      expect((await box(sessionId)).expectedBalanceMinor).toBe('5000000')
      expect(await invoiceBalance(invoice.id)).toBe('10000.00')
    })

    it('un pago o gasto escrito a mano en la caja, sin documento, se sigue revirtiendo', async () => {
      const sessionId = await openBox('C1M')

      for (const input of [{ type: 'SUPPLIER_PAYMENT', accountingConcept: 'SUPPLIER_ADVANCES' }, { type: 'EXPENSE' }]) {
        const movement = await cash().operations.move({ sessionId, amount: '2000', reason: 'Manual', reference: 'Recibo 1', idempotencyKey: key(), ...input })

        expect((await box(sessionId)).expectedBalanceMinor).toBe('4800000')
        await cash().operations.reverse({ sessionId, movementId: movement.id, reason: 'error', idempotencyKey: key() })
        expect((await box(sessionId)).expectedBalanceMinor).toBe('5000000')
      }
    })

    it('caja del pago cerrada: el efectivo entra en la caja abierta de quien anula; la cerrada y su arqueo no cambian', async () => {
      const supplier = await newSupplier('1002')
      const invoice = await invoiceOf(supplier.id, 'C2', 10)
      const closed = await openBox('C2A')
      const before = await balances()
      const { payment } = await call('paySupplier', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, method: 'CASH', amount: '5000', sessionId: closed, applications: [{ invoiceId: invoice.id, amount: '5000' }] } })

      expect(payment.sessionId).toBe(closed)
      await closeBox(closed)
      const frozen = { session: await box(closed), movements: await cash().operations.movements(closed) }

      expect(frozen.session).toMatchObject({ status: 'CLOSED', expectedBalanceMinor: '4500000', countAtCloseMinor: '4500000', varianceMinor: '0' })
      const foreign = await openBox('C2B', other)
      const mine = await openBox('C2C')
      const opened = await balances()
      const count = await entries()

      // Sin caja, con la caja cerrada y con la de otro operador: nada cambia.
      expect(await call('voidSupplierPayment', { id: payment.id, reason: 'Pago errado' })).toMatchObject({ success: false, code: 'CASH_RETURN_SESSION_REQUIRED' })
      expect(await call('voidSupplierPayment', { id: payment.id, reason: 'Pago errado', returnSessionId: closed })).toMatchObject({ success: false, code: 'SESSION_NOT_OPEN' })
      expect(await call('voidSupplierPayment', { id: payment.id, reason: 'Pago errado', returnSessionId: foreign })).toMatchObject({ success: false, code: 'SESSION_OPERATOR_MISMATCH' })
      expect(await call('voidSupplierPayment', { id: payment.id, reason: '  ', returnSessionId: mine })).toMatchObject({ success: false, code: 'PURCHASE_REASON_REQUIRED' })
      expect(await entries()).toBe(count)
      expect(await invoiceBalance(invoice.id)).toBe('5000.00')

      expect(await call('voidSupplierPayment', { id: payment.id, reason: 'Pago errado', returnSessionId: mine })).toMatchObject({ success: true, payment: { status: 'VOIDED', voidReason: 'Pago errado', applied: '0.00' } })
      expect({ session: await box(closed), movements: await cash().operations.movements(closed) }).toEqual(frozen)
      expect((await box(foreign)).expectedBalanceMinor).toBe('5000000')
      expect((await box(mine)).expectedBalanceMinor).toBe('5500000')
      expect(await cash().operations.movements(mine)).toEqual([expect.objectContaining({ type: 'REVERSAL', direction: 'IN', amountMinor: '500000', reference: `Pago a proveedor #${payment.number}`, reason: 'Anulación de pago a proveedor: Pago errado' })])
      expect(await invoiceBalance(invoice.id)).toBe('10000.00')
      expect(await payables(supplier.id)).toMatchObject({ openInvoices: '10000.00', ledgerPayable: '10000.00', ledgerAdvances: '0.00', reconciled: true })
      // Dos asientos inversos: el del movimiento de caja (1330/1105) y el del pago (2205/1330). Las cuentas vuelven a como estaban.
      expect(await entries()).toBe(count + 2)
      const after = await balances()

      expect(after['2205']).toBe(before['2205'])
      expect(after['1330'] ?? 0).toBe(before['1330'] ?? 0)
      expect(after['1105'] - opened['1105']).toBe(500000)

      expect(await call('voidSupplierPayment', { id: payment.id, reason: 'Pago errado', returnSessionId: mine })).toMatchObject({ success: false, code: 'PURCHASE_PAYMENT_VOIDED' })
      expect((await box(mine)).expectedBalanceMinor).toBe('5500000')
    })

    it('caja del pago aún abierta: el dinero vuelve solo a esa caja y solo lo anula quien la abrió', async () => {
      const supplier = await newSupplier('1003')
      const invoice = await invoiceOf(supplier.id, 'C3', 10)
      const own = await openBox('C3A')
      const second = await openBox('C3B')
      const { payment } = await call('paySupplier', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, method: 'CASH', amount: '5000', sessionId: own, applications: [{ invoiceId: invoice.id, amount: '5000' }] } })

      expect(await call('voidSupplierPayment', { id: payment.id, reason: 'x', returnSessionId: second })).toMatchObject({ success: false, code: 'CASH_RETURN_SESSION_OPEN' })
      expect(await call('voidSupplierPayment', { id: payment.id, reason: 'x' }, other)).toMatchObject({ success: false, code: 'SESSION_OPERATOR_MISMATCH' })
      expect([(await box(own)).expectedBalanceMinor, (await box(second)).expectedBalanceMinor]).toEqual(['4500000', '5000000'])
      expect(await invoiceBalance(invoice.id)).toBe('5000.00')
    })
  })

  it('anticipo aplicado a la factura equivocada: se deshace solo esa aplicación y el pago sigue vigente', async () => {
    const supplier = await newSupplier('1501')
    const [a, b, c] = [await invoiceOf(supplier.id, 'D1', 10), await invoiceOf(supplier.id, 'D2', 10), await invoiceOf(supplier.id, 'D3', 10)]
    const { payment } = await call('paySupplier', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, method: 'BANK', amount: '9000', applications: [{ invoiceId: a.id, amount: '1000' }], advance: { amount: '8000', reason: 'Anticipo acordado' } } })
    const before = await balances()
    const wrong = await call('applySupplierAdvance', { paymentId: payment.id, applications: [{ invoiceId: b.id, amount: '3000' }, { invoiceId: c.id, amount: '500' }] })
    const right = await call('applySupplierAdvance', { paymentId: payment.id, applications: [{ invoiceId: b.id, amount: '200' }] })
    const batch = wrong.payment.applications.find((item: { amount: string }) => item.amount === '3000.00').advanceBatch as string

    expect(right.payment.applications.filter((item: { advanceBatch: string | null }) => item.advanceBatch === batch)).toHaveLength(2)
    expect(right.payment.applications.find((item: { amount: string }) => item.amount === '1000.00').advanceBatch).toBeNull()
    const count = await entries()

    expect(await call('voidSupplierPayment', { id: payment.id, reason: ' ', advanceBatch: batch })).toMatchObject({ success: false, code: 'PURCHASE_REASON_REQUIRED' })
    expect(await call('voidSupplierPayment', { id: payment.id, reason: 'Factura equivocada', advanceBatch: batch })).toMatchObject({ success: true, payment: { status: 'POSTED', applied: '1200.00', unapplied: '7800.00' } })
    expect([await invoiceBalance(a.id), await invoiceBalance(b.id), await invoiceBalance(c.id)]).toEqual(['9000.00', '9800.00', '10000.00'])
    expect(await entries()).toBe(count + 1)
    const after = await balances()

    expect([after['2205'] - before['2205'], after['1330'] - before['1330']]).toEqual([20000, -20000])
    expect(await call('voidSupplierPayment', { id: payment.id, reason: 'otra vez', advanceBatch: batch })).toMatchObject({ success: false, code: 'PURCHASE_ADVANCE_APPLICATION_NOT_FOUND' })
    // Anular después el pago completo solo reversa lo que seguía vigente.
    expect((await call('voidSupplierPayment', { id: payment.id, reason: 'Todo errado' })).success).toBe(true)
    expect([await invoiceBalance(a.id), await invoiceBalance(b.id), await invoiceBalance(c.id)]).toEqual(['10000.00', '10000.00', '10000.00'])
    expect(await payables(supplier.id)).toMatchObject({ openInvoices: '30000.00', ledgerPayable: '30000.00', ledgerAdvances: '0.00', reconciled: true })
  })

  describe('documento repetido', () => {
    const CUFE = 'abcdef0123456789abcdef0123456789'

    it('reconoce la misma factura con el prefijo pegado, guiones o minúsculas, nombra con cuál choca y no toca existencias', async () => {
      const supplier = await newSupplier('2001')
      const product = await newProduct('Doc')
      const receiptLineId = await receive(supplier.id, product, 10)
      const first = await call('registerSupplierInvoice', invoiceArgs(supplier.id, receiptLineId, 'FE', '1001', { cufe: CUFE }))

      expect(first.success).toBe(true)
      const count = await entries()

      for (const [prefix, number] of [['', 'FE1001'], ['', 'fe-1001'], ['fe', '1001']]) {
        const repeated = await call('registerSupplierInvoice', invoiceArgs(supplier.id, receiptLineId, prefix, number))

        expect(repeated).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_DUPLICATE' })
        expect(repeated.message).toContain(`#${first.invoice.number}, documento FE 1001 del 2026-12-01`)
      }
      expect(await call('registerSupplierInvoice', invoiceArgs(supplier.id, receiptLineId, 'FE', '1002', { cufe: CUFE.toUpperCase() })))
        .toMatchObject({ success: false, code: 'PURCHASE_INVOICE_DUPLICATE', message: expect.stringContaining('CUFE') })
      const direct = { thirdPartyId: supplier.id, docKind: 'ELECTRONIC_INVOICE', docPrefix: '', docNumber: 'FE-1001', issueDate: '2026-12-01', lines: [{ unitType: 'PRODUCT', unitId: product, qty: 3, unitPrice: '1000' }] }

      expect(await call('registerDirectPurchase', { idempotencyKey: key(), input: direct })).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_DUPLICATE' })
      expect(await stockOf(product)).toBe(10)
      expect(await entries()).toBe(count)
      // Otro número, el mismo número de otro proveedor y uno anulado sí se registran.
      expect((await call('registerSupplierInvoice', invoiceArgs(supplier.id, receiptLineId, 'FE', '10010'))).success).toBe(true)
      const second = await newSupplier('2002')

      expect((await call('registerSupplierInvoice', invoiceArgs(second.id, await receive(second.id, await newProduct('Doc2'), 1), '', 'FE1001'))).success).toBe(true)
    })

    it('encuentra una factura guardada con la clave anterior (prefijo separado)', async () => {
      const supplier = await newSupplier('2003')
      const receiptLineId = await receive(supplier.id, await newProduct('Vieja'), 5)
      const old = await call('registerSupplierInvoice', invoiceArgs(supplier.id, receiptLineId, 'AB', '7'))

      await sandbox.db.models.SupplierInvoice.schema(sandbox.db.tenant).update({ docKey: `${supplier.id}|AB|7` }, { where: { id: old.invoice.id } })
      expect(await call('registerSupplierInvoice', invoiceArgs(supplier.id, receiptLineId, '', 'AB7'))).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_DUPLICATE' })
      expect((await call('voidSupplierInvoice', { id: old.invoice.id, reason: 'Error' })).success).toBe(true)
      expect((await call('registerSupplierInvoice', invoiceArgs(supplier.id, receiptLineId, '', 'AB7'))).success).toBe(true)
    })

    it('la nota crédito repetida con guion se rechaza', async () => {
      const supplier = await newSupplier('2004')
      const invoice = await invoiceOf(supplier.id, 'N1', 10)
      const note = (docNumber: string, base: string) => call('registerSupplierCreditNote', { idempotencyKey: key(), input: { invoiceId: invoice.id, docNumber, issueDate: '2026-12-02', reason: 'Rebaja', lines: [{ invoiceLineId: invoice.lines[0].id, qty: 0, base }] } })

      expect((await note('NC-1', '1000')).success).toBe(true)
      expect(await note('nc1', '1000')).toMatchObject({ success: false, code: 'PURCHASE_CREDIT_NOTE_DUPLICATE', message: expect.stringContaining('NC-1') })
      expect(await invoiceBalance(invoice.id)).toBe('9000.00')
    })
  })

  describe('límites de la factura', () => {
    it('no se anula si el producto se movió después: saldo, existencias y asientos quedan igual', async () => {
      const supplier = await newSupplier('3001')
      const product = await newProduct('Movido')
      const receiptLineId = await receive(supplier.id, product, 5)
      const { invoice } = await call('registerSupplierInvoice', invoiceArgs(supplier.id, receiptLineId, '', 'V1', { lines: [{ receiptLineId, qty: 5, unitPrice: '1200' }] }))

      await receive(supplier.id, product, 2)
      const count = await entries()

      expect(await call('voidSupplierInvoice', { id: invoice.id, reason: 'Error' })).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_VOID_BLOCKED' })
      expect(await invoiceBalance(invoice.id)).toBe('6000.00')
      expect(await stockOf(product)).toBe(7)
      expect(await entries()).toBe(count)
    })

    it('pagada no se anula y dice que primero se anula el pago; anulado el pago, sí', async () => {
      const supplier = await newSupplier('3003')
      const invoice = await invoiceOf(supplier.id, 'PAG', 1)
      const { payment } = await call('paySupplier', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, method: 'BANK', amount: '1000', applications: [{ invoiceId: invoice.id, amount: '1000' }] } })

      expect(await call('voidSupplierInvoice', { id: invoice.id, reason: 'Error' })).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_HAS_PAYMENTS', message: expect.stringContaining('anula primero el pago') })
      await call('voidSupplierPayment', { id: payment.id, reason: 'Error' })
      expect(await call('voidSupplierInvoice', { id: invoice.id, reason: 'Error' })).toMatchObject({ success: true, invoice: { status: 'VOIDED' } })
    })

    it('una nota crédito no supera lo que se debe', async () => {
      const supplier = await newSupplier('3002')
      const invoice = await invoiceOf(supplier.id, 'V2', 10)

      expect((await call('paySupplier', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, method: 'BANK', amount: '8000', applications: [{ invoiceId: invoice.id, amount: '8000' }] } })).success).toBe(true)
      const count = await entries()

      expect(await call('registerSupplierCreditNote', { idempotencyKey: key(), input: { invoiceId: invoice.id, docNumber: 'NC9', issueDate: '2026-12-02', reason: 'Rebaja', lines: [{ invoiceLineId: invoice.lines[0].id, qty: 0, base: '2000.01' }] } }))
        .toMatchObject({ success: false, code: 'PURCHASE_CREDIT_EXCEEDS_BALANCE' })
      expect(await invoiceBalance(invoice.id)).toBe('2000.00')
      expect(await entries()).toBe(count)
    })
  })

  describe('orden de compra', () => {
    const lines = (unitId: string, qty: number, unitPrice: string) => [{ unitType: 'PRODUCT', unitId, qty, unitPrice }]

    it('se edita con éxito; quien parte de una versión vieja no pisa ni aprueba, y un cliente sin versión sigue igual', async () => {
      const supplier = await newSupplier('4001')
      const product = await newProduct('Orden')
      const { order } = await call('createPurchaseOrder', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, lines: lines(product, 2, '1000') } })

      await new Promise(resolve => setTimeout(resolve, 5))
      const edited = await call('updatePurchaseOrder', { id: order.id, expectedUpdatedAt: order.updatedAt, input: { thirdPartyId: supplier.id, notes: 'Mía', lines: lines(product, 3, '1500.50') } })

      expect(edited).toMatchObject({ success: true, order: { status: 'DRAFT', notes: 'Mía', subtotal: '4501.50', total: '4501.50', lines: [{ unitId: product, qtyOrdered: 3, unitPrice: '1500.50' }] } })
      expect(edited.order.lines).toHaveLength(1)

      expect(await call('updatePurchaseOrder', { id: order.id, expectedUpdatedAt: order.updatedAt, input: { thirdPartyId: supplier.id, notes: 'Pisa', lines: lines(product, 99, '1') } })).toMatchObject({ success: false, code: 'PURCHASE_ORDER_CHANGED' })
      expect(await call('approvePurchaseOrder', { id: order.id, expectedUpdatedAt: order.updatedAt })).toMatchObject({ success: false, code: 'PURCHASE_ORDER_CHANGED' })
      expect((await purchases().Query.purchaseOrder(null, { id: order.id }, context())).order).toMatchObject({ status: 'DRAFT', notes: 'Mía', total: '4501.50' })

      expect((await call('updatePurchaseOrder', { id: order.id, input: { thirdPartyId: supplier.id, lines: lines(product, 4, '1000') } })).order.total).toBe('4000.00')
      const current = (await purchases().Query.purchaseOrder(null, { id: order.id }, context())).order

      expect(await call('approvePurchaseOrder', { id: order.id, expectedUpdatedAt: current.updatedAt })).toMatchObject({ success: true, order: { status: 'APPROVED' } })
      expect(await call('approvePurchaseOrder', { id: order.id })).toMatchObject({ success: false })
    })

    it('se cierra al recibir una parte; ya cerrada no se recibe ni se cierra otra vez; rechaza un producto ajeno', async () => {
      const supplier = await newSupplier('4002')
      const product = await newProduct('Parcial')
      const foreign = await newProduct('Ajeno')
      const { order } = await call('createPurchaseOrder', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, lines: lines(product, 5, '1000') } })
      const receipt = (unitId: string, qty: number, purchaseOrderLineId = order.lines[0].id) => call('receiveGoods', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, purchaseOrderId: order.id, lines: [{ unitType: 'PRODUCT', unitId, qty, unitCost: '1000', purchaseOrderLineId }] } })

      expect(await receipt(product, 1)).toMatchObject({ success: false, code: 'PURCHASE_ORDER_NOT_RECEIVABLE' })
      await call('approvePurchaseOrder', { id: order.id })
      const count = await entries()

      expect(await receipt(foreign, 1)).toMatchObject({ success: false, code: 'PURCHASE_RECEIPT_LINE_NOT_IN_ORDER' })
      for (const qty of [0, -1, 1.5]) expect(await receipt(product, qty)).toMatchObject({ success: false, code: 'PURCHASE_LINE_QTY_INVALID' })
      expect([await stockOf(product), await stockOf(foreign), await entries()]).toEqual([0, 0, count])
      expect((await receipt(product, 2)).success).toBe(true)

      expect(await call('closePurchaseOrder', { id: order.id, reason: 'No llega el resto' })).toMatchObject({ success: true, order: { status: 'CLOSED', closeReason: 'No llega el resto', lines: [{ qtyOrdered: 5, qtyReceived: 2 }] } })
      expect(await call('closePurchaseOrder', { id: order.id, reason: 'otra vez' })).toMatchObject({ success: false })
      expect(await receipt(product, 1)).toMatchObject({ success: false, code: 'PURCHASE_ORDER_NOT_RECEIVABLE' })
      expect(await stockOf(product)).toBe(2)
    })

    it('cerrar: si llegó mercancía después de abrirla, avisa y no cierra; con la versión vigente cierra', async () => {
      const supplier = await newSupplier('4004')
      const product = await newProduct('Recibida al cerrar')
      const { order } = await call('createPurchaseOrder', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, lines: lines(product, 5, '1000') } })

      await call('approvePurchaseOrder', { id: order.id })
      const receipt = (qty: number) => call('receiveGoods', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, purchaseOrderId: order.id, lines: [{ unitType: 'PRODUCT', unitId: product, qty, unitCost: '1000', purchaseOrderLineId: order.lines[0].id }] } })
      const read = async () => (await purchases().Query.purchaseOrder(null, { id: order.id }, context())).order

      await receipt(2)
      const seen = await read()

      await new Promise(resolve => setTimeout(resolve, 5))
      expect((await receipt(1)).success).toBe(true)
      expect(await call('closePurchaseOrder', { id: order.id, reason: 'No llega más', expectedUpdatedAt: seen.updatedAt })).toMatchObject({ success: false, code: 'PURCHASE_ORDER_CHANGED' })
      const current = await read()

      expect(current).toMatchObject({ status: 'PARTIALLY_RECEIVED', lines: [{ qtyReceived: 3 }] })
      expect(await call('closePurchaseOrder', { id: order.id, reason: 'No llega más', expectedUpdatedAt: current.updatedAt })).toMatchObject({ success: true, order: { status: 'CLOSED' } })
      expect(await stockOf(product)).toBe(3)
    })

    it('producto del proveedor: quien parte de una versión vieja o ya quitada no pisa ni recrea', async () => {
      const supplier = await newSupplier('4005')
      const input = { thirdPartyId: supplier.id, unitType: 'PRODUCT', unitId: await newProduct('Condiciones'), conversionFactor: 6 }
      const { supplierProduct: seen } = await call('upsertSupplierProduct', { input })

      await new Promise(resolve => setTimeout(resolve, 5))
      const { supplierProduct: edited } = await call('upsertSupplierProduct', { input: { ...input, conversionFactor: 12, expectedUpdatedAt: seen.updatedAt } })

      expect(edited.conversionFactor).toBe(12)
      expect(await call('upsertSupplierProduct', { input: { ...input, conversionFactor: 24, expectedUpdatedAt: seen.updatedAt } })).toMatchObject({ success: false, code: 'SUPPLIER_PRODUCT_CHANGED' })
      const list = async () => (await purchases().Query.supplierProducts(null, { thirdPartyId: supplier.id }, context())).items

      expect(await list()).toMatchObject([{ conversionFactor: 12 }])
      await call('removeSupplierProduct', { id: edited.id })
      expect(await call('upsertSupplierProduct', { input: { ...input, expectedUpdatedAt: edited.updatedAt } })).toMatchObject({ success: false, code: 'SUPPLIER_PRODUCT_CHANGED' })
      expect(await list()).toEqual([])
    })

    it('cancelar dos veces conserva el primer motivo', async () => {
      const supplier = await newSupplier('4003')
      const { order } = await call('createPurchaseOrder', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, lines: lines(await newProduct('Cancelada'), 1, '1000') } })

      expect((await call('cancelPurchaseOrder', { id: order.id, reason: 'Primero' })).success).toBe(true)
      expect((await call('cancelPurchaseOrder', { id: order.id, reason: 'Segundo' })).success).toBe(false)
      expect((await purchases().Query.purchaseOrder(null, { id: order.id }, context())).order).toMatchObject({ status: 'CANCELLED', closeReason: 'Primero' })
    })
  })

  describe('proveedor', () => {
    const load = async (id: string) => (await parties().Query.thirdParty(null, { id }, context())).thirdParty

    it('edita con éxito; quien parte de una versión vieja no pisa los datos', async () => {
      const supplier = await newSupplier('5001')

      await new Promise(resolve => setTimeout(resolve, 5))
      const input = supplierInput('5001')

      expect(await party('updateThirdParty', { id: supplier.id, expectedUpdatedAt: supplier.updatedAt, input: { ...input, name: 'Nuevo nombre', paymentTermDays: 45 } })).toMatchObject({ success: true, thirdParty: { name: 'Nuevo nombre', paymentTermDays: 45 } })
      expect(await party('updateThirdParty', { id: supplier.id, expectedUpdatedAt: supplier.updatedAt, input: { ...input, name: 'Pisado' } })).toMatchObject({ success: false, code: 'THIRD_PARTY_CHANGED' })
      expect(await load(supplier.id)).toMatchObject({ name: 'Nuevo nombre', paymentTermDays: 45 })
      expect((await party('updateThirdParty', { id: supplier.id, input: { ...input, name: 'Sin versión' } })).thirdParty.name).toBe('Sin versión')
    })

    it('con deuda no pierde el rol y archivar pide confirmar; archivado se le paga lo que se debe, sin anticipos nuevos', async () => {
      const supplier = await newSupplier('5002')
      const invoice = await invoiceOf(supplier.id, 'A1', 10)

      expect(await party('updateThirdParty', { id: supplier.id, input: { ...supplierInput('5002'), isSupplier: false, isCustomer: true } })).toMatchObject({ success: false, code: 'THIRD_PARTY_SUPPLIER_IN_USE' })
      expect((await load(supplier.id)).isSupplier).toBe(true)
      const refused = await party('archiveThirdParty', { id: supplier.id })

      expect(refused).toMatchObject({ success: false, code: 'THIRD_PARTY_HAS_PENDING', message: expect.stringContaining('10000.00') })
      expect((await load(supplier.id)).status).toBe('ACTIVE')
      expect(await party('archiveThirdParty', { id: supplier.id, confirmPending: true })).toMatchObject({ success: true, thirdParty: { status: 'ARCHIVED' } })
      expect(await party('archiveThirdParty', { id: supplier.id })).toMatchObject({ success: true, thirdParty: { status: 'ARCHIVED' } })

      const pay = (amount: string, advance?: { amount: string, reason: string }) => call('paySupplier', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, method: 'BANK', amount, applications: [{ invoiceId: invoice.id, amount: '10000' }], advance } })
      const count = await entries()

      expect(await pay('10000.01', { amount: '0.01', reason: 'Anticipo' })).toMatchObject({ success: false, code: 'PURCHASE_SUPPLIER_INACTIVE' })
      expect(await entries()).toBe(count)
      expect(await pay('10000')).toMatchObject({ success: true, payment: { applied: '10000.00', unapplied: '0.00' } })
      expect(await invoiceBalance(invoice.id)).toBe('0.00')
    })

    it.each([
      ['anticipo', async (id: string) => await call('paySupplier', { idempotencyKey: key(), input: { thirdPartyId: id, method: 'BANK', amount: '700', advance: { amount: '700', reason: 'Anticipo acordado' } } }), '700.00 de anticipos'],
      ['orden abierta', async (id: string) => await call('createPurchaseOrder', { idempotencyKey: key(), input: { thirdPartyId: id, lines: [{ unitType: 'PRODUCT', unitId: await newProduct(`O-${id}`), qty: 1, unitPrice: '1' }] } }), '1 orden(es)'],
      ['recepción sin factura', async (id: string) => await receive(id, await newProduct(`R-${id}`), 1), '1 recepción(es)']
    ])('archivar avisa de un pendiente: %s', async (name, prepare, message) => {
      const supplier = await newSupplier(`51${name.length}`)

      await prepare(supplier.id)
      expect(await party('archiveThirdParty', { id: supplier.id })).toMatchObject({ success: false, code: 'THIRD_PARTY_HAS_PENDING', message: expect.stringContaining(message) })
    })

    it('archivar: una compra nacida después de abrir el proveedor lo detiene y sigue activo', async () => {
      const supplier = await newSupplier('5009')
      const seen = (await parties().Query.thirdParty(null, { id: supplier.id }, context())).thirdParty

      expect(seen.status).toBe('ACTIVE')
      await receive(supplier.id, await newProduct('Entre leer y archivar'), 1)
      const [archived, ordered] = await Promise.all([
        party('archiveThirdParty', { id: supplier.id }),
        call('createPurchaseOrder', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, lines: [{ unitType: 'PRODUCT', unitId: await newProduct('A la vez'), qty: 1, unitPrice: '1000' }] } })
      ])

      expect(archived).toMatchObject({ success: false, code: 'THIRD_PARTY_HAS_PENDING' })
      expect(ordered.success).toBe(true)
      expect((await parties().Query.thirdParty(null, { id: supplier.id }, context())).thirdParty.status).toBe('ACTIVE')
    })

    it('sin pendientes se archiva y pierde el rol sin preguntas', async () => {
      const supplier = await newSupplier('5003')

      expect(await party('updateThirdParty', { id: supplier.id, input: { ...supplierInput('5003'), isSupplier: false, isCustomer: true } })).toMatchObject({ success: true, thirdParty: { isSupplier: false } })
      expect(await party('archiveThirdParty', { id: supplier.id })).toMatchObject({ success: true, thirdParty: { status: 'ARCHIVED' } })
    })
  })

  describe('perfil tributario', () => {
    const year = Number(bogotaDate().slice(0, 4))
    const schedule = (thirdPartyId: string, input: Record<string, unknown>, correctsVersionId?: string) => party('scheduleThirdPartyTaxProfile', { thirdPartyId, correctsVersionId, input: { ...flags, reason: 'Cambio', ...input } })
    const profiles = async (thirdPartyId: string) => (await parties().Query.thirdPartyTaxProfiles(null, { thirdPartyId }, context())).profiles

    it('rechaza un año absurdo al programar y al crear; admite hasta el fin del año siguiente', async () => {
      const supplier = await newSupplier('6001')

      expect(await schedule(supplier.id, { validFrom: '2062-01-01' })).toMatchObject({ success: false, code: 'THIRD_PARTY_PROFILE_DATE_TOO_FAR' })
      expect(await schedule(supplier.id, { validFrom: `${year + 2}-01-01` })).toMatchObject({ success: false, code: 'THIRD_PARTY_PROFILE_DATE_TOO_FAR' })
      expect(await profiles(supplier.id)).toHaveLength(1)
      expect((await schedule(supplier.id, { validFrom: `${year + 1}-12-31` })).success).toBe(true)
      expect(await party('createThirdParty', { input: supplierInput('6002'), profile: { ...flags, validFrom: '2062-01-01' } })).toMatchObject({ success: false, code: 'THIRD_PARTY_PROFILE_DATE_TOO_FAR' })
    })

    it('corrige la fecha de la última vigencia sin uso y deja rastro de lo anterior; no corrige una ya cerrada', async () => {
      const supplier = await newSupplier('6003')
      const [first, last] = (await schedule(supplier.id, { validFrom: `${year + 1}-06-01`, simpleRegime: true })).profiles
      const fixed = await schedule(supplier.id, { validFrom: `${year + 1}-02-01`, simpleRegime: false, reason: 'Fecha mal digitada' }, last.id)

      expect(fixed.profiles).toHaveLength(2)
      expect(fixed.profiles).toMatchObject([
        { id: first.id, validFrom: '2026-01-01', validTo: `${year + 1}-02-01` },
        { id: last.id, validFrom: `${year + 1}-02-01`, validTo: null, simpleRegime: false, reason: `Fecha mal digitada [Antes: desde ${year + 1}-06-01, IVA sí, INC no, GC no, AR no, SIMPLE sí, factura sí, por ${actor.id}]` }
      ])
      expect(await schedule(supplier.id, { validFrom: '2026-02-01' }, first.id)).toMatchObject({ success: false, code: 'THIRD_PARTY_PROFILE_NOT_LAST' })
      expect(await schedule(supplier.id, { validFrom: '2026-01-01' }, last.id)).toMatchObject({ success: false, code: 'THIRD_PARTY_PROFILE_NOT_AFTER' })
      expect(await profiles(supplier.id)).toEqual(fixed.profiles)
    })

    it('IVA mal marcado al crear se corrige antes de facturar; con una factura vigente ya no', async () => {
      const supplier = await newSupplier('6004')
      const [initial] = await profiles(supplier.id)

      expect((await schedule(supplier.id, { validFrom: '2026-01-01', vatResponsible: false }, initial.id)).success).toBe(true)
      const receiptLineId = await receive(supplier.id, await newProduct('Iva'), 1)
      const taxed = () => invoiceArgs(supplier.id, receiptLineId, '', 'I1', { lines: [{ receiptLineId, qty: 1, unitPrice: '1000', taxCode: 'IVA_19', destination: 'TAXED' }] })

      expect((await call('registerSupplierInvoice', taxed())).success).toBe(false)
      expect((await schedule(supplier.id, { validFrom: '2026-01-01', vatResponsible: true }, initial.id)).success).toBe(true)
      const { invoice } = await call('registerSupplierInvoice', taxed())

      expect(invoice.tax).toBe('190.00')
      const before = await profiles(supplier.id)

      expect(await schedule(supplier.id, { validFrom: '2026-01-01', vatResponsible: false }, initial.id)).toMatchObject({ success: false, code: 'THIRD_PARTY_PROFILE_USED', message: expect.stringContaining(`#${invoice.number}`) })
      expect(await profiles(supplier.id)).toEqual(before)
    })
  })

  describe('datos inválidos: nada se escribe', () => {
    it('pago: valor 0, negativo o con tres decimales, sin caja y proveedor inexistente', async () => {
      const supplier = await newSupplier('7001')
      const count = await entries()
      const pay = (input: Record<string, unknown>) => call('paySupplier', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, method: 'BANK', amount: '10', ...input } })

      for (const amount of ['0', '-5', '1.234', '']) expect(await pay({ amount })).toMatchObject({ success: false, code: 'PURCHASE_PAYMENT_AMOUNT_INVALID' })
      expect(await pay({ method: 'CASH' })).toMatchObject({ success: false, code: 'PURCHASE_PAYMENT_SESSION_REQUIRED' })
      expect(await pay({ thirdPartyId: 'no-existe', advance: { amount: '10', reason: 'Anticipo acordado' } })).toMatchObject({ success: false, code: 'PURCHASE_SUPPLIER_NOT_FOUND' })
      expect((await purchases().Query.supplierPayments(null, { thirdPartyId: supplier.id }, context())).total).toBe(0)
      expect(await entries()).toBe(count)
    })

    it('devolución al proveedor: 0, negativos, decimales y motivo vacío', async () => {
      const supplier = await newSupplier('7002')
      const product = await newProduct('Devuelto')
      const receiptLineId = await receive(supplier.id, product, 5)
      const count = await entries()

      for (const qty of [0, -1, 1.5]) expect((await call('returnGoodsToSupplier', { idempotencyKey: key(), receiptLineId, qty, reason: 'Dañado' })).success).toBe(false)
      expect(await call('returnGoodsToSupplier', { idempotencyKey: key(), receiptLineId, qty: 1, reason: ' ' })).toMatchObject({ success: false, code: 'PURCHASE_REASON_REQUIRED' })
      expect([await stockOf(product), await entries()]).toEqual([5, count])
    })

    it('nota crédito: cantidad inválida; la misma clave repite la nota y con otro contenido se rechaza', async () => {
      const supplier = await newSupplier('7003')
      const invoice = await invoiceOf(supplier.id, 'Z1', 10)
      const input = (qty: number, base?: string) => ({ invoiceId: invoice.id, docNumber: 'NCZ', issueDate: '2026-12-02', reason: 'Rebaja', lines: [{ invoiceLineId: invoice.lines[0].id, qty, base }] })
      const count = await entries()

      for (const qty of [-1, 1.5]) expect((await call('registerSupplierCreditNote', { idempotencyKey: key(), input: input(qty) })).success).toBe(false)
      expect(await entries()).toBe(count)
      const idempotencyKey = key()
      const first = await call('registerSupplierCreditNote', { idempotencyKey, input: input(0, '1000') })
      const again = await call('registerSupplierCreditNote', { idempotencyKey, input: input(0, '1000') })

      expect(again.creditNote.id).toBe(first.creditNote.id)
      expect(await call('registerSupplierCreditNote', { idempotencyKey, input: input(0, '2000') })).toMatchObject({ success: false, code: 'PURCHASE_IDEMPOTENCY_CONFLICT' })
      expect(await invoiceBalance(invoice.id)).toBe('9000.00')
      expect(await entries()).toBe(count + 1)
    })

    it('producto del proveedor: quitarlo dos veces responde que no existe y se puede volver a vincular', async () => {
      const supplier = await newSupplier('7004')
      const input = { thirdPartyId: supplier.id, unitType: 'PRODUCT', unitId: await newProduct('Vinculado'), conversionFactor: 6 }
      const { supplierProduct } = await call('upsertSupplierProduct', { input })

      expect((await call('removeSupplierProduct', { id: supplierProduct.id })).success).toBe(true)
      expect(await call('removeSupplierProduct', { id: supplierProduct.id })).toMatchObject({ success: false, code: 'PURCHASE_SUPPLIER_PRODUCT_NOT_FOUND' })
      expect(await call('upsertSupplierProduct', { input })).toMatchObject({ success: true, supplierProduct: { conversionFactor: 6 } })
    })

    it('restaurar: inexistente se rechaza y repetir deja lo mismo; perfil: misma fecha y motivo vacío se rechazan', async () => {
      const supplier = await newSupplier('7005')

      expect(await party('restoreThirdParty', { id: 'no-existe' })).toMatchObject({ success: false, code: 'THIRD_PARTY_NOT_FOUND' })
      await party('archiveThirdParty', { id: supplier.id })
      for (let time = 0; time < 2; time++) expect(await party('restoreThirdParty', { id: supplier.id })).toMatchObject({ success: true, thirdParty: { status: 'ACTIVE' } })
      const schedule = (reason: string) => party('scheduleThirdPartyTaxProfile', { thirdPartyId: supplier.id, input: { ...flags, validFrom: '2026-01-01', reason } })

      expect(await schedule('x')).toMatchObject({ success: false, code: 'THIRD_PARTY_PROFILE_NOT_AFTER' })
      expect(await schedule(' ')).toMatchObject({ success: false, code: 'THIRD_PARTY_PROFILE_REASON_REQUIRED' })
      expect((await parties().Query.thirdPartyTaxProfiles(null, { thirdPartyId: supplier.id }, context())).profiles).toHaveLength(1)
    })

    it('compra directa: cantidades y precios inválidos no dejan recepción, factura ni existencias', async () => {
      const supplier = await newSupplier('7006')
      const product = await newProduct('Directa')
      const before = [await entries(), Number((await sql<{ n: number }>(`SELECT COUNT("id") AS "n" FROM ${t('goods_receipts')}`))[0].n)]
      const direct = (line: Record<string, unknown>) => call('registerDirectPurchase', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, docKind: 'ELECTRONIC_INVOICE', docNumber: 'D1', issueDate: '2026-12-01', lines: [{ unitType: 'PRODUCT', unitId: product, qty: 1, unitPrice: '1000', ...line }] } })

      for (const qty of [0, -1, 1.5]) expect(await direct({ qty })).toMatchObject({ success: false, code: 'PURCHASE_LINE_QTY_INVALID' })
      for (const unitPrice of ['-1', '1.005']) expect(await direct({ unitPrice })).toMatchObject({ success: false, code: 'PURCHASE_LINE_PRICE_INVALID' })
      expect(await direct({ unitPrice: '' })).toMatchObject({ success: false, code: 'PURCHASE_LINE_COST_REQUIRED' })
      expect([await entries(), Number((await sql<{ n: number }>(`SELECT COUNT("id") AS "n" FROM ${t('goods_receipts')}`))[0].n)]).toEqual(before)
      expect(await stockOf(product)).toBe(0)
      expect((await direct({ qty: 2 })).success).toBe(true)
      expect(await stockOf(product)).toBe(2)
    })

    it('costo de apertura: vacío, repetidos y negativo no escriben nada', async () => {
      const product = await newProduct('Apertura')

      await sandbox.db.models.Product.schema(sandbox.db.tenant).update({ stock: 4 }, { where: { pId: product } })
      const count = await entries()
      const line = (unitCost: string) => ({ unitType: 'PRODUCT', unitId: product, unitCost })
      const open = (lines: unknown[]) => call('openInventoryValuation', { idempotencyKey: key(), lines })

      expect(await open([])).toMatchObject({ success: false, code: 'VALUATION_OPENING_EMPTY' })
      expect(await open([line('100'), line('200')])).toMatchObject({ success: false, code: 'PURCHASE_LINE_DUPLICATE' })
      expect(await open([line('-1')])).toMatchObject({ success: false, code: 'PURCHASE_LINE_PRICE_INVALID' })
      expect(await entries()).toBe(count)
      expect((await open([line('100')])).success).toBe(true)
      expect(await entries()).toBe(count + 1)
    })

    it('repetir la misma edición, el archivo o anular sin motivo no duplica ni cambia nada', async () => {
      const supplier = await newSupplier('7007')
      const product = await newProduct('Repetida')
      const input = { thirdPartyId: supplier.id, lines: [{ unitType: 'PRODUCT', unitId: product, qty: 2, unitPrice: '1000' }] }
      const { order } = await call('createPurchaseOrder', { idempotencyKey: key(), input })

      for (let time = 0; time < 2; time++) {
        const { order: edited } = await call('updatePurchaseOrder', { id: order.id, input: { ...input, notes: 'Igual' } })

        expect([edited.lines.length, edited.total, edited.notes, edited.number]).toEqual([1, '2000.00', 'Igual', order.number])
        expect(await party('updateThirdParty', { id: supplier.id, input: { ...supplierInput('7007'), name: 'Renombrado' } })).toMatchObject({ success: true, thirdParty: { id: supplier.id, name: 'Renombrado' } })
      }
      const { payment } = await call('paySupplier', { idempotencyKey: key(), input: { thirdPartyId: supplier.id, method: 'BANK', amount: '10', advance: { amount: '10', reason: 'Anticipo acordado' } } })
      const count = await entries()

      expect(await call('voidSupplierPayment', { id: payment.id, reason: '  ' })).toMatchObject({ success: false, code: 'PURCHASE_REASON_REQUIRED' })
      expect(await entries()).toBe(count)
      for (let time = 0; time < 2; time++) expect(await party('archiveThirdParty', { id: supplier.id, confirmPending: true })).toMatchObject({ success: true, thirdParty: { status: 'ARCHIVED' } })
    })
  })
})
