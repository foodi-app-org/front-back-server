/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = '11000000-0000-4000-8000-000000000002'
const actor = { id: '21000000-0000-4000-8000-000000000002', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

const purchases = () => require('../interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const cash = () => require('@modules/cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(actor)
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })

describe('Pagos a proveedor y cuentas por pagar — integración SQLite', () => {
  let supplierId: string
  let invoiceA: string
  let invoiceB: string
  let sessionId: string

  beforeAll(async () => {
    await sandbox.setup()
    supplierId = (await parties().Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Distribuidora Andina', isSupplier: true, isCustomer: false, paymentTermDays: 30 },
      profile: { vatResponsible: true, validFrom: '2026-01-01' }
    }, context())).thirdParty.id
    const product = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: 'Arroz', pCode: 'A', ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
    const receipt = await purchases().Mutation.receiveGoods(null, { idempotencyKey: 'sp-rec-0001', input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: product, qty: 20, unitCost: '1000' }] } }, context())
    const invoice = async (number: string, issueDate: string) => (await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: `sp-inv-${number}`, input: {
      thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: number, issueDate, lines: [{ receiptLineId: receipt.receipt.lines[0].id, qty: 10, unitPrice: '1000' }]
    } }, context())).invoice.id

    invoiceA = await invoice('A1', '2026-09-01')
    invoiceB = await invoice('B1', '2026-12-01')
    const services = cash()
    const register = await services.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })
    const method = (await services.financialMethodReader.findAll(STORE)).find((x: { financialKind: string }) => x.financialKind === 'CASH')

    sessionId = (await services.operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 1 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'sp-open-1', selectedPaymentMethodIds: [method.payId]
    })).id
  })
  afterAll(async () => { await sandbox.teardown() })

  const payables = async () => (await purchases().Query.supplierPayables(null, { asOf: '2026-12-09' }, context())).items[0]

  it('antigüedad y conciliación inicial: 10.000 vencida 61-90 días y 10.000 corriente; cuadra con 2205', async () => {
    expect(await payables()).toMatchObject({ days61to90: '10000.00', current: '10000.00', openInvoices: '20000.00', ledgerPayable: '20000.00', advances: '0.00', reconciled: true })
  })

  it('pago por banco con abono parcial y anticipo; aplicación posterior del anticipo; no se sobre-aplica', async () => {
    expect(await purchases().Mutation.paySupplier(null, { idempotencyKey: 'sp-pay-0001', input: { thirdPartyId: supplierId, method: 'BANK', amount: '100', applications: [{ invoiceId: invoiceA, amount: '200' }] } }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_PAYMENT_OVERAPPLIED' })
    const paid = await purchases().Mutation.paySupplier(null, { idempotencyKey: 'sp-pay-0002', input: {
      thirdPartyId: supplierId, method: 'BANK', amount: '12000', reference: 'TRF 123', applications: [{ invoiceId: invoiceA, amount: '10000' }], advance: { amount: '2000', reason: 'Anticipo acordado' }
    } }, context())

    expect(paid).toMatchObject({ success: true, payment: { applied: '10000.00', unapplied: '2000.00' } })
    expect(await payables()).toMatchObject({ openInvoices: '10000.00', advances: '2000.00', ledgerPayable: '10000.00', ledgerAdvances: '2000.00', reconciled: true })
    expect(await purchases().Mutation.applySupplierAdvance(null, { paymentId: paid.payment.id, applications: [{ invoiceId: invoiceB, amount: '3000' }] }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_PAYMENT_OVERAPPLIED' })
    expect(await purchases().Mutation.applySupplierAdvance(null, { paymentId: paid.payment.id, applications: [{ invoiceId: invoiceB, amount: '2000' }] }, context()))
      .toMatchObject({ success: true, payment: { unapplied: '0.00' } })
    expect(await payables()).toMatchObject({ openInvoices: '8000.00', advances: '0.00', ledgerPayable: '8000.00', ledgerAdvances: '0.00', reconciled: true })
    expect(await purchases().Mutation.voidSupplierInvoice(null, { id: invoiceA, reason: 'x' }, context())).toMatchObject({ success: false, code: 'PURCHASE_INVOICE_HAS_PAYMENTS' })
  })

  it('pago en efectivo desde la caja: sale de la caja, abona la factura y cuadra 1330 por tercero; la anulación reingresa el efectivo', async () => {
    const before = BigInt((await cash().operations.getSession(sessionId)).expectedBalanceMinor)
    const paid = await purchases().Mutation.paySupplier(null, { idempotencyKey: 'sp-pay-0003', input: {
      thirdPartyId: supplierId, method: 'CASH', amount: '5000', sessionId, applications: [{ invoiceId: invoiceB, amount: '5000' }]
    } }, context())

    expect(paid).toMatchObject({ success: true, payment: { method: 'CASH', applied: '5000.00' } })
    expect(BigInt((await cash().operations.getSession(sessionId)).expectedBalanceMinor)).toBe(before - 500000n)
    expect(await payables()).toMatchObject({ openInvoices: '3000.00', ledgerPayable: '3000.00', ledgerAdvances: '0.00', reconciled: true })
    expect(await purchases().Mutation.paySupplier(null, { idempotencyKey: 'sp-pay-0004', input: { thirdPartyId: supplierId, method: 'BANK', amount: '1', applications: [{ invoiceId: invoiceB, amount: '3000.01' }] } }, context()))
      .toMatchObject({ success: false, code: 'PURCHASE_PAYMENT_OVERAPPLIED' })

    const voided = await purchases().Mutation.voidSupplierPayment(null, { id: paid.payment.id, reason: 'Pago duplicado' }, context())

    expect(voided).toMatchObject({ success: true, payment: { status: 'VOIDED' } })
    expect(BigInt((await cash().operations.getSession(sessionId)).expectedBalanceMinor)).toBe(before)
    expect(await payables()).toMatchObject({ openInvoices: '8000.00', ledgerPayable: '8000.00', ledgerAdvances: '0.00', reconciled: true })
  })

  it('reintentar una aplicación no duplica abono y una clave con otro valor se rechaza', async () => {
    const paid = await purchases().Mutation.paySupplier(null, { idempotencyKey: 'sp-advance-idempotency', input: { thirdPartyId: supplierId, method: 'BANK', amount: '10', advance: { amount: '10', reason: 'Anticipo acordado' } } }, context())

    expect(paid.success).toBe(true)
    const args = { paymentId: paid.payment.id, idempotencyKey: 'advance-application-001', applications: [{ invoiceId: invoiceB, amount: '1.25' }] }
    const first = await purchases().Mutation.applySupplierAdvance(null, args, context())

    expect(first).toMatchObject({ success: true, payment: { applied: '1.25', unapplied: '8.75' } })
    const replay = await purchases().Mutation.applySupplierAdvance(null, args, context())

    expect(replay).toMatchObject({ success: true, payment: { applied: '1.25', unapplied: '8.75' } })
    expect(replay.payment.applications).toHaveLength(1)
    const conflict = await purchases().Mutation.applySupplierAdvance(null, { ...args, applications: [{ invoiceId: invoiceB, amount: '2' }] }, context())

    expect(conflict).toMatchObject({ success: false, code: 'PURCHASE_IDEMPOTENCY_CONFLICT' })
    expect((await payables()).reconciled).toBe(true)
  })

  it('página de cartera: búsqueda por nombre sin tildes o documento, filtros por tramo, paginación y resumen global', async () => {
    const page = async (args: Record<string, unknown>) => await purchases().Query.supplierPayables(null, { asOf: '2026-12-09', ...args }, context())
    const all = await page({})

    expect(all).toMatchObject({ success: true, total: 1 })
    expect(all.items[0]).toMatchObject({ supplierName: 'Distribuidora Andina', document: 'NIT 800197268-4', invoiceCount: 1, expenseCount: 0, overdue: '0.00' })
    expect(all.summary).toMatchObject({ total: all.items[0].openInvoices, advances: all.items[0].advances, suppliersWithBalance: 1, unreconciled: 0 })
    expect((await page({ search: 'ANDINÁ' })).total).toBe(1)
    expect((await page({ search: '800.197' })).total).toBe(1)
    expect((await page({ search: 'otro proveedor' })).total).toBe(0)
    expect((await page({ bucket: 'CURRENT' })).total).toBe(1)
    expect((await page({ bucket: 'OVER_90' })).total).toBe(0)
    expect((await page({ bucket: 'ADVANCES' })).total).toBe(1)
    // El resumen no depende del filtro ni de la página.
    const filtered = await page({ bucket: 'OVER_90', limit: 1, offset: 5 })

    expect(filtered.items).toHaveLength(0)
    expect(filtered.summary.total).toBe(all.summary.total)
    expect(await page({ bucket: 'NOPE' })).toMatchObject({ success: false, code: 'PURCHASE_FILTER_INVALID' })
  })

  it('doble clic con la misma clave registra un solo pago; dos pagos concurrentes no superan el saldo de la factura', async () => {
    const balance = async () => (await purchases().Query.supplierInvoices(null, { thirdPartyId: supplierId, onlyOpen: true, limit: 50 }, context())).items.find((item: { id: string }) => item.id === invoiceB).balance as string
    const due = await balance()
    const input = { thirdPartyId: supplierId, method: 'BANK', amount: '1', applications: [{ invoiceId: invoiceB, amount: '1' }] }
    const [a, b] = await Promise.all([
      purchases().Mutation.paySupplier(null, { idempotencyKey: 'sp-double-click', input }, context()),
      purchases().Mutation.paySupplier(null, { idempotencyKey: 'sp-double-click', input }, context())
    ])

    expect(a.success && b.success).toBe(true)
    expect(a.payment.id).toBe(b.payment.id)
    const afterDouble = await balance()

    expect(Number(afterDouble)).toBeCloseTo(Number(due) - 1, 2)
    const full = { thirdPartyId: supplierId, method: 'BANK', amount: afterDouble, applications: [{ invoiceId: invoiceB, amount: afterDouble }] }
    const results = await Promise.all([
      purchases().Mutation.paySupplier(null, { idempotencyKey: 'sp-race-0001', input: full }, context()),
      purchases().Mutation.paySupplier(null, { idempotencyKey: 'sp-race-0002', input: full }, context())
    ])

    expect(results.filter(item => item.success)).toHaveLength(1)
    expect(results.find(item => !item.success)).toMatchObject({ code: 'PURCHASE_PAYMENT_EXCEEDS_BALANCE' })
    expect((await purchases().Query.supplierInvoices(null, { thirdPartyId: supplierId, onlyOpen: true, limit: 50 }, context())).items.some((item: { id: string }) => item.id === invoiceB)).toBe(false)
    expect((await payables()).reconciled).toBe(true)
  })

  it('un libro descuadrado se reporta como no conciliado con saldo contable negativo, sin fallar', async () => {
    const db = sandbox.db.connect()
    const t = (name: string) => `\`${sandbox.db.tenant}.${name}\``
    const before = await payables()
    // Descuadre simulado (último test: el libro es solo de anexión): una línea de débito extra a cuentas por pagar
    // del proveedor, copiada de una existente, deja el saldo contable en −123,45.
    const extra = String(BigInt(before.ledgerPayable.replace('.', '')) + BigInt(12345))

    await db.query(
      `INSERT INTO ${t('journal_entry_lines')} ("id","idStore","entryId","lineNo","accountId","debitMinor","creditMinor","memo","thirdPartyId")
       SELECT 'unbalanced-line-1', l."idStore", l."entryId", 900, l."accountId", :extra, 0, 'descuadre de prueba', l."thirdPartyId"
       FROM ${t('journal_entry_lines')} l JOIN ${t('accounting_mappings')} m ON m."accountId" = l."accountId"
       WHERE m."concept" = 'ACCOUNTS_PAYABLE' AND l."thirdPartyId" = :party ORDER BY l."id" LIMIT 1`,
      { replacements: { extra, party: supplierId } })
    expect(await payables()).toMatchObject({ ledgerPayable: '-123.45', reconciled: false })
  })
})
