/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Gastos (plan de proveedores, fase 1) — integración SQLite con un comercio real migrado: categorías con su cuenta,
 * pago por banco con IVA descontable, a crédito con pagos y conciliación de CxP, en efectivo desde la caja (reclasificación),
 * documento duplicado, idempotencia, anulación y resumen por categoría. Importes en pesos; el diario guarda centavos.
 */
const STORE = '12000000-0000-4000-8000-000000000003'
const actor = { id: '22000000-0000-4000-8000-000000000003', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(180_000)

const expenses = () => require('../interfaces/graphql/resolvers/expenses.resolver').expensesResolvers
const purchases = () => require('@modules/purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const cash = () => require('@modules/cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(actor)
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date())
const register = async (key: string, input: Record<string, unknown>) => await expenses().Mutation.registerExpense(null, { idempotencyKey: key, input: { docKind: 'ELECTRONIC_INVOICE', docNumber: key, issueDate: today, ...input } }, context())
const line = (categoryKey: string, amount: string, extra: Record<string, unknown> = {}) => ({ categoryKey, description: `Gasto ${categoryKey}`, amount, ...extra })

describe('Gastos — integración SQLite', () => {
  let supplierId: string
  let sessionId: string
  const t = (name: string) => `\`${sandbox.db.tenant}.${name}\``
  const sql = async <T>(text: string, replacements: Record<string, unknown> = {}) => await sandbox.db.connect().query(text, { replacements, type: 'SELECT' }) as T[]
  /** Saldo (débito − crédito, en pesos) de una cuenta por código, de todo el diario. */
  const balance = async (code: string): Promise<number> => Number((await sql<{ net: number | null }>(
    `SELECT SUM(l."debitMinor" - l."creditMinor") AS "net" FROM ${t('journal_entry_lines')} l JOIN ${t('accounting_accounts')} a ON a."id" = l."accountId" WHERE a."code" = :code`, { code }))[0]?.net ?? 0) / 100
  const entryLines = async (sourceType: string, sourceId: string) => (await sql<{ code: string, debit: number, credit: number }>(
    `SELECT a."code" AS "code", l."debitMinor" AS "debit", l."creditMinor" AS "credit" FROM ${t('journal_entry_lines')} l JOIN ${t('journal_entries')} e ON e."id" = l."entryId"
     JOIN ${t('accounting_accounts')} a ON a."id" = l."accountId" WHERE e."sourceType" = :sourceType AND e."sourceId" = :sourceId ORDER BY l."lineNo"`, { sourceType, sourceId }))
    .map(row => [row.code, Number(row.debit) / 100, Number(row.credit) / 100])

  beforeAll(async () => {
    await sandbox.setup()
    supplierId = (await parties().Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '900123456', name: 'Inmobiliaria Centro', isSupplier: true, isCustomer: false, paymentTermDays: 30 },
      profile: { vatResponsible: true, validFrom: '2026-01-01' }
    }, context())).thirdParty.id
    const services = cash()
    const registerBox = await services.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })
    const method = (await services.financialMethodReader.findAll(STORE)).find((x: { financialKind: string }) => x.financialKind === 'CASH')
    sessionId = (await services.operations.open({
      registerId: registerBox.id, details: [{ denominationMinor: '5000000', quantity: 10 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'exp-open-1', selectedPaymentMethodIds: [method.payId]
    })).id
  })
  afterAll(async () => { await sandbox.teardown() })

  it('catálogo de categorías y cuentas sembradas en el comercio', async () => {
    const result = await expenses().Query.expenseCategories(null, {}, context())
    expect(result.categories.map((category: { key: string }) => category.key)).toEqual(['PAYROLL', 'FEES', 'RENT', 'UTILITIES', 'MAINTENANCE', 'MARKETING', 'SUPPLIES', 'TRANSPORT', 'OTHER'])
    // El primer asiento siembra los mapeos del comercio (también en comercios existentes).
    await register('exp-seed-0001', { paymentMode: 'BANK', lines: [line('OTHER', '1000')] })
    const codes = (await sql<{ code: string }>(`SELECT a."code" AS "code" FROM ${t('accounting_mappings')} m JOIN ${t('accounting_accounts')} a ON a."id" = m."accountId" WHERE m."concept" LIKE 'EXPENSE_%' ORDER BY a."code"`)).map(row => row.code)
    expect(codes).toEqual(['5105', '5110', '5120', '5135', '5145', '5155', '519525', '523560'])
  })

  it('por banco con dos categorías e IVA descontable: asiento exacto y totales', async () => {
    const result = await register('exp-bank-0001', {
      paymentMode: 'BANK', thirdPartyId: supplierId, docPrefix: 'FE', reference: 'TRF 99',
      lines: [line('RENT', '1000000', { taxAmount: '190000', taxTreatment: 'DEDUCTIBLE' }), line('UTILITIES', '200000.50', { taxAmount: '38000.10' })]
    })
    expect(result).toMatchObject({ success: true, expense: { status: 'POSTED', subtotal: '1200000.50', tax: '228000.10', deductible: '190000.00', nonRecoverable: '38000.10', total: '1428000.60', paid: '1428000.60', balance: '0.00', supplierName: 'Inmobiliaria Centro' } })
    expect(await entryLines('EXPENSE_DOCUMENT', result.expense.id)).toEqual([
      ['5120', 1000000, 0], ['5135', 238000.6, 0], ['240810', 190000, 0], ['111005', 0, 1428000.6]
    ])
  })

  it('reglas: IVA descontable exige documento, categoría válida, documento duplicado, idempotencia y conflicto', async () => {
    expect(await register('exp-rule-0001', { docKind: 'NO_DOCUMENT', paymentMode: 'BANK', lines: [line('SUPPLIES', '5000', { taxAmount: '950', taxTreatment: 'DEDUCTIBLE' })] })).toMatchObject({ success: false, code: 'EXPENSE_DOC_NOT_SUPPORTING' })
    expect(await register('exp-rule-0002', { paymentMode: 'BANK', lines: [line('NOPE', '5000')] })).toMatchObject({ success: false, code: 'EXPENSE_CATEGORY_INVALID' })
    expect(await register('exp-rule-0003', { paymentMode: 'BANK', lines: [line('SUPPLIES', '0')] })).toMatchObject({ success: false, code: 'EXPENSE_AMOUNT_INVALID' })
    expect(await register('exp-rule-0004', { paymentMode: 'CREDIT', lines: [line('SUPPLIES', '5000')] })).toMatchObject({ success: false, code: 'EXPENSE_SUPPLIER_REQUIRED' })
    expect(await register('exp-rule-0005', { paymentMode: 'CASH', lines: [line('SUPPLIES', '5000')] })).toMatchObject({ success: false, code: 'EXPENSE_SESSION_REQUIRED' })
    // Mismo documento del proveedor con otra clave: duplicado.
    expect(await register('exp-rule-0006', { paymentMode: 'BANK', thirdPartyId: supplierId, docPrefix: 'FE', docNumber: 'exp-bank-0001', lines: [line('RENT', '1')] })).toMatchObject({ success: false, code: 'EXPENSE_DOCUMENT_DUPLICATE' })
    // Misma clave y contenido: la misma respuesta, sin un segundo asiento. Otra clave de contenido: conflicto.
    const first = await register('exp-idem-0001', { paymentMode: 'BANK', lines: [line('MARKETING', '30000')] })
    const again = await register('exp-idem-0001', { paymentMode: 'BANK', lines: [line('MARKETING', '30000')] })
    expect(again.expense.id).toBe(first.expense.id)
    expect((await sql<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${t('journal_entries')} WHERE "sourceType" = 'EXPENSE_DOCUMENT' AND "sourceId" = :id`, { id: first.expense.id }))[0].n).toBe(1)
    expect(await register('exp-idem-0001', { paymentMode: 'BANK', lines: [line('MARKETING', '30001')] })).toMatchObject({ success: false, code: 'EXPENSE_IDEMPOTENCY_CONFLICT' })
  })

  it('a crédito: deuda con tercero en 2205, aparece en cuentas por pagar, se paga por banco y por caja, y la conciliación cuadra', async () => {
    const credit = await register('exp-credit-0001', { paymentMode: 'CREDIT', thirdPartyId: supplierId, docPrefix: 'F', lines: [line('FEES', '500000', { taxAmount: '95000', taxTreatment: 'DEDUCTIBLE' })] })
    expect(credit).toMatchObject({ success: true, expense: { total: '595000.00', paid: '0.00', balance: '595000.00' } })
    expect(credit.expense.dueDate > credit.expense.issueDate).toBe(true)
    expect(await entryLines('EXPENSE_DOCUMENT', credit.expense.id)).toEqual([['5110', 500000, 0], ['240810', 95000, 0], ['2205', 0, 595000]])
    const payables = async () => (await purchases().Query.supplierPayables(null, {}, context())).items.find((item: { supplierName: string }) => item.supplierName === 'Inmobiliaria Centro')
    expect(await payables()).toMatchObject({ openInvoices: '595000.00', ledgerPayable: '595000.00', reconciled: true })
    const bank = await expenses().Mutation.payExpense(null, { idempotencyKey: 'exp-pay-0001', expenseId: credit.expense.id, input: { amount: '200000', method: 'BANK', reference: 'TRF 5' } }, context())
    expect(bank).toMatchObject({ success: true, expense: { paid: '200000.00', balance: '395000.00' } })
    expect(await entryLines('EXPENSE_PAYMENT', bank.expense.payments[0].id)).toEqual([['2205', 200000, 0], ['111005', 0, 200000]])
    const before = BigInt((await cash().operations.getSession(sessionId)).expectedBalanceMinor)
    const box = await expenses().Mutation.payExpense(null, { idempotencyKey: 'exp-pay-0002', expenseId: credit.expense.id, input: { amount: '95000', method: 'CASH', sessionId } }, context())
    expect(box).toMatchObject({ success: true, expense: { paid: '295000.00', balance: '300000.00' } })
    expect(BigInt((await cash().operations.getSession(sessionId)).expectedBalanceMinor)).toBe(before - 9_500_000n)
    expect(await payables()).toMatchObject({ openInvoices: '300000.00', ledgerPayable: '300000.00', ledgerAdvances: '0.00', reconciled: true })
    // Reglas de pago.
    expect(await expenses().Mutation.payExpense(null, { idempotencyKey: 'exp-pay-0003', expenseId: credit.expense.id, input: { amount: '300000.01', method: 'BANK' } }, context())).toMatchObject({ success: false, code: 'EXPENSE_PAYMENT_EXCEEDS_BALANCE' })
    expect(await expenses().Mutation.voidExpense(null, { id: credit.expense.id, reason: 'prueba' }, context())).toMatchObject({ success: false, code: 'EXPENSE_HAS_PAYMENTS' })
    // Replay del mismo pago: sin segundo movimiento.
    const replay = await expenses().Mutation.payExpense(null, { idempotencyKey: 'exp-pay-0001', expenseId: credit.expense.id, input: { amount: '200000', method: 'BANK', reference: 'TRF 5' } }, context())
    expect(replay).toMatchObject({ success: true, expense: { paid: '295000.00' } })
    // Dos pagos casi simultáneos que juntos exceden el saldo: solo uno entra.
    const results = await Promise.all(['exp-pay-0004', 'exp-pay-0005'].map(async key => await expenses().Mutation.payExpense(null, { idempotencyKey: key, expenseId: credit.expense.id, input: { amount: '200000', method: 'BANK' } }, context())))
    expect(results.filter((result: { success: boolean }) => result.success)).toHaveLength(1)
    expect(results.find((result: { success: boolean }) => !result.success)).toMatchObject({ code: 'EXPENSE_PAYMENT_EXCEEDS_BALANCE' })
    expect(await payables()).toMatchObject({ openInvoices: '100000.00', ledgerPayable: '100000.00', reconciled: true })
  })

  it('en efectivo: sale de la caja y se reclasifica de 5195 a la categoría; «otros» queda en 5195', async () => {
    const before = BigInt((await cash().operations.getSession(sessionId)).expectedBalanceMinor)
    const base5195 = await balance('5195')
    const base5145 = await balance('5145')
    const maintenance = await register('exp-cash-0001', { docKind: 'POS_TICKET', paymentMode: 'CASH', sessionId, lines: [line('MAINTENANCE', '80000')] })
    expect(maintenance).toMatchObject({ success: true, expense: { total: '80000.00', paid: '80000.00', paymentMode: 'CASH' } })
    expect(BigInt((await cash().operations.getSession(sessionId)).expectedBalanceMinor)).toBe(before - 8_000_000n)
    expect(await balance('5145')).toBe(base5145 + 80000)
    expect(await balance('5195')).toBe(base5195)
    const other = await register('exp-cash-0002', { docKind: 'NO_DOCUMENT', paymentMode: 'CASH', sessionId, lines: [line('OTHER', '12000')] })
    expect(other.success).toBe(true)
    expect(await balance('5195')).toBe(base5195 + 12000)
    expect(await entryLines('EXPENSE_DOCUMENT', other.expense.id)).toEqual([])
    expect(await expenses().Mutation.voidExpense(null, { id: maintenance.expense.id, reason: 'prueba' }, context())).toMatchObject({ success: false, code: 'EXPENSE_CASH_VOID_UNSUPPORTED' })
  })

  it('anulación por reverso espejo; resumen por categoría y listado con filtros', async () => {
    const created = await register('exp-void-0001', { paymentMode: 'BANK', lines: [line('TRANSPORT', '45000')] })
    const before = await balance('5155')
    const voided = await expenses().Mutation.voidExpense(null, { id: created.expense.id, reason: 'Duplicado' }, context())
    expect(voided).toMatchObject({ success: true, expense: { status: 'VOIDED', voidReason: 'Duplicado' } })
    expect(await balance('5155')).toBe(before - 45000)
    expect(await expenses().Mutation.voidExpense(null, { id: created.expense.id, reason: 'Duplicado' }, context())).toMatchObject({ success: true, expense: { status: 'VOIDED' } })
    const summary = (await expenses().Query.expenseSummary(null, { from: today, to: today }, context())).summary
    const byKey = Object.fromEntries(summary.byCategory.map((row: { categoryKey: string, amount: string }) => [row.categoryKey, row.amount]))
    // Vigentes de hoy: arriendo 1.000.000; servicios 238.000,60; honorarios 500.000; mantenimiento 80.000; publicidad 30.000; otros 1.000 + 12.000; la anulada no suma.
    expect(byKey).toEqual({ RENT: '1000000.00', FEES: '500000.00', UTILITIES: '238000.60', MAINTENANCE: '80000.00', MARKETING: '30000.00', OTHER: '13000.00' })
    expect(summary.total).toBe('1861000.60')
    const page = (await expenses().Query.expenses(null, { categoryKey: 'RENT' }, context())).page
    expect(page.total).toBe(1)
    expect(page.items[0].lines[0]).toMatchObject({ categoryLabel: 'Arriendo', amount: '1000000.00', deductible: '190000.00' })
    expect((await expenses().Query.expenses(null, { status: 'VOIDED' }, context())).page.total).toBe(1)
  })

  it('aislamiento: los gastos de otro comercio en el mismo esquema no se ven ni suman', async () => {
    await sandbox.db.connect().query(`INSERT INTO ${t('expenses')} ("id","idStore","number","docKind","docPrefix","issueDate","dueDate","accountingDate","paymentMode","status","subtotalMinor","taxMinor","deductibleMinor","nonRecoverableMinor","totalMinor","paidMinor","idempotencyKey","requestHash","createdBy","createdAt")
      VALUES ('x-1','otro-comercio',1,'NO_DOCUMENT','',:d,:d,:d,'BANK','POSTED',99900000,0,0,0,99900000,99900000,'otro-key-0001','h','x',:at)`, { replacements: { d: today, at: new Date().toISOString() } })
    await sandbox.db.connect().query(`INSERT INTO ${t('expense_lines')} ("id","idStore","expenseId","lineNo","categoryKey","description","baseMinor","taxMinor","deductibleMinor","nonRecoverableMinor") VALUES ('xl-1','otro-comercio','x-1',1,'RENT','x',99900000,0,0,0)`)
    const summary = (await expenses().Query.expenseSummary(null, { from: today, to: today }, context())).summary
    expect(summary.total).toBe('1861000.60')
    expect((await expenses().Query.expense(null, { id: 'x-1' }, context())).expense).toBeNull()
  })
})
