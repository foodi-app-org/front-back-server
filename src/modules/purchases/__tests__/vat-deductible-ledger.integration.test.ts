/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * IVA descontable del periodo = movimiento de 240810 en el diario: facturas, gastos, notas crédito y anulaciones,
 * con el documento y su anulación en el mismo mes y en meses distintos. Valores escritos a mano, en pesos.
 */
const STORE = '12000000-0000-4000-8000-0000000000d6'
const actor = { id: '22000000-0000-4000-8000-0000000000d6', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(180_000)
jest.useFakeTimers({
  now: new Date('2026-04-12T10:00:00-05:00'),
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
    'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout']
})
const on = (day: string) => jest.setSystemTime(new Date(`${day}T10:00:00-05:00`))
const purchases = () => require('../interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers
const expenses = () => require('@modules/expenses/interfaces/graphql/resolvers/expenses.resolver').expensesResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })

type VatRow = { taxCode: string, reason: string, base: number, tax: number, deductible: number, nonRecoverable: number }

describe('IVA descontable frente al diario — integración SQLite', () => {
  let supplierId: string
  let rice: string
  let n = 0
  const t = (name: string) => `\`${sandbox.db.tenant}.${name}\``
  // SQL plano: el diario no tiene modelo Sequelize.
  const ledger = async (from: string, to: string): Promise<number> => Number((await sandbox.db.connect().query(
    `SELECT COALESCE(SUM(l."debitMinor" - l."creditMinor"), 0) AS "net" FROM ${t('journal_entry_lines')} l JOIN ${t('journal_entries')} e ON e."id" = l."entryId"
     JOIN ${t('accounting_accounts')} a ON a."id" = l."accountId" WHERE a."code" = '240810' AND e."accountingDate" BETWEEN :from AND :to`,
    { replacements: { from, to }, type: 'SELECT' }) as Array<{ net: number }>)[0].net) / 100
  const report = async (from: string, to: string, suppliers: string[] = []): Promise<VatRow[]> =>
    await new (require('../application/purchase-reports').PurchaseReports)(STORE).vatDeductible(from, to, suppliers)
  const deductible = (rows: VatRow[]): number => rows.reduce((total, row) => total + Math.round(row.deductible * 100), 0) / 100
  /** La métrica del tablero, por el resolver que la sirve. */
  const metricTrend = async (from: string, to: string) => (await require('@modules/dashboard_commercial/interfaces/graphql/resolvers/dashboard-commercial.resolver').dashboardCommercialResolvers.Query.getDashboardSalesTrend(
    null, { filter: { preset: 'custom', from, to }, metrics: ['purchase_vat_deductible'] }, { ...context(), access: { idStore: STORE, isOwner: true, eId: null, role: null, permissions: { dashboard: ['read'], finance: ['read'], purchases: ['read'] } } }))
  const metric = async (from: string, to: string): Promise<number> => (await metricTrend(from, to)).metrics[0].value
  const daily = async (from: string, to: string): Promise<Array<[string, number]>> => (await new (require('../application/purchase-metrics').SequelizePurchaseMetrics)(STORE).daily(from, to))
    .filter((day: { vatDeductible: bigint }) => day.vatDeductible !== 0n).map((day: { date: string, vatDeductible: bigint }) => [day.date, Number(day.vatDeductible) / 100]).sort()
  const expectPeriod = async (from: string, to: string, expected: number): Promise<VatRow[]> => {
    const rows = await report(from, to)

    expect({ report: deductible(rows), ledger: await ledger(from, to), metric: await metric(from, to) }).toEqual({ report: expected, ledger: expected, metric: expected })

    return rows
  }
  /** Factura de 10 u a 6.000 + IVA 19 % = base 60.000, IVA 11.400. */
  const invoice = async (): Promise<{ id: string, lines: Array<{ id: string }> }> => {
    const key = `vat-${++n}`
    const received = await purchases().Mutation.receiveGoods(null, { idempotencyKey: `${key}-rec`, input: { thirdPartyId: supplierId, lines: [{ unitType: 'PRODUCT', unitId: rice, qty: 10, unitCost: '6000' }] } }, context())
    const result = await purchases().Mutation.registerSupplierInvoice(null, { idempotencyKey: `${key}-inv`, input: {
      thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docNumber: key, issueDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date()),
      lines: [{ receiptLineId: received.receipt.lines[0].id, qty: 10, unitPrice: '6000', taxCode: 'IVA_19', destination: 'TAXED' }]
    } }, context())

    expect(result).toMatchObject({ success: true, invoice: { tax: '11400.00', deductible: '11400.00' } })

    return result.invoice
  }
  const expense = async (lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}): Promise<string> => {
    const key = `vat-exp-${++n}`
    const result = await expenses().Mutation.registerExpense(null, { idempotencyKey: key, input: {
      docKind: 'ELECTRONIC_INVOICE', docNumber: key, issueDate: '2026-04-01', paymentMode: 'BANK', thirdPartyId: supplierId, lines, ...extra
    } }, context())

    expect(result).toMatchObject({ success: true })

    return result.expense.id
  }
  const rent = { categoryKey: 'RENT', description: 'Arriendo', amount: '1000000', taxAmount: '190000', taxTreatment: 'DEDUCTIBLE' }
  const voidInvoice = async (id: string) => expect(await purchases().Mutation.voidSupplierInvoice(null, { id, reason: 'Documento equivocado' }, context())).toMatchObject({ success: true })
  const voidExpense = async (id: string) => expect(await expenses().Mutation.voidExpense(null, { id, reason: 'Documento equivocado' }, context())).toMatchObject({ success: true })

  beforeAll(async () => {
    await sandbox.setup()
    supplierId = (await parties().Mutation.createThirdParty(null, {
      input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Distribuidora Andina', isSupplier: true, isCustomer: false, paymentTermDays: 30 },
      profile: { vatResponsible: true, validFrom: '2026-01-01' }
    }, context())).thirdParty.id
    rice = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: 'Arroz', pCode: 'A', ProPrice: 10000, pState: 1, idStore: STORE, manageStock: true, stock: 0 })).get('pId'))
  })
  afterAll(async () => { jest.useRealTimers(); await sandbox.teardown() })

  it('sin documentos (y sin tablas de gastos) el reporte queda vacío', async () => {
    expect(await report('2026-01-01', '2026-12-31')).toEqual([])
  })

  it('H7 — factura de abril anulada en mayo: +11.400 en abril y −11.400 en mayo, como el diario', async () => {
    on('2026-04-12')
    const bill = await invoice()

    on('2026-05-02')
    await voidInvoice(bill.id)
    const april = await expectPeriod('2026-04-01', '2026-04-30', 11400)

    expect(april).toEqual([{ taxCode: 'IVA_19', reason: 'DEDUCTIBLE', base: 60000, tax: 11400, deductible: 11400, nonRecoverable: 0 }])
    const may = await expectPeriod('2026-05-01', '2026-05-31', -11400)

    expect(may).toEqual([{ taxCode: 'IVA_19', reason: 'Anulación de facturas', base: -60000, tax: -11400, deductible: -11400, nonRecoverable: 0 }])
    await expectPeriod('2026-04-01', '2026-05-31', 0)
    expect(await daily('2026-04-01', '2026-05-31')).toEqual([['2026-04-12', 11400], ['2026-05-02', -11400]])
  })

  it('H7 — anulada en el mismo mes: el documento y su anulación suman 0', async () => {
    on('2026-06-03')
    const bill = await invoice()
    const cost = await expense([rent])

    on('2026-06-20')
    await voidInvoice(bill.id)
    await voidExpense(cost)
    const june = await expectPeriod('2026-06-01', '2026-06-30', 0)

    expect(june.map(row => [row.taxCode, row.reason, row.deductible])).toEqual([
      ['IVA_19', 'DEDUCTIBLE', 11400], ['IVA_19', 'Anulación de facturas', -11400], ['IVA_19', 'Gastos', 190000], ['IVA_19', 'Anulación de gastos', -190000]
    ])
    // Cada fecha por separado, también dentro del mes.
    await expectPeriod('2026-06-01', '2026-06-19', 201400)
    await expectPeriod('2026-06-20', '2026-06-20', -201400)
    expect(await daily('2026-06-01', '2026-06-30')).toEqual([['2026-06-03', 201400], ['2026-06-20', -201400]])
  })

  it('H6 — factura 11.400, nota crédito −1.140 y gasto 190.000 el mismo día: 200.260', async () => {
    on('2026-07-10')
    const bill = await invoice()

    expect(await purchases().Mutation.registerSupplierCreditNote(null, { idempotencyKey: 'vat-nc-0001', input: {
      invoiceId: bill.id, docNumber: 'NC-1', issueDate: '2026-07-10', reason: 'Unidad defectuosa', lines: [{ invoiceLineId: bill.lines[0].id, qty: 1 }]
    } }, context())).toMatchObject({ success: true, creditNote: { deductible: '1140.00' } })
    await expense([rent])
    const day = await expectPeriod('2026-07-10', '2026-07-10', 200260)

    expect(day).toContainEqual({ taxCode: 'IVA_19', reason: 'Gastos', base: 1000000, tax: 190000, deductible: 190000, nonRecoverable: 0 })
    expect(day).toContainEqual({ taxCode: 'Notas crédito', reason: 'Reversión', base: -6000, tax: -1140, deductible: -1140, nonRecoverable: 0 })
    const ReportDataService = require('@modules/reports/infrastructure/data/report-data.service').ReportDataService
    const service = new ReportDataService(sandbox.db.tenant)

    expect((await service.build('purchases.vatDeductible', '2026-07-10', '2026-07-10', 'America/Bogota')).summary).toEqual([{ label: 'IVA descontable neto', value: 200260 }])
    expect((await service.build('financial.taxes', '2026-07-10', '2026-07-10', 'America/Bogota')).summary)
      .toContainEqual({ label: 'IVA descontable de compras y gastos (neto de notas crédito y anulaciones)', value: 200260 })
    // Con proveedor: solo sus documentos.
    expect(deductible(await report('2026-07-10', '2026-07-10', [supplierId]))).toBe(200260)
    expect(await report('2026-07-10', '2026-07-10', ['otro'])).toEqual([])
  })

  it('tarifa de cada gasto: 5 %, redondeada, sin impuesto, INC no descontable y una que no es de ley', async () => {
    on('2026-08-05')
    await expense([
      { categoryKey: 'FEES', description: 'Honorarios', amount: '200000', taxAmount: '10000', taxTreatment: 'DEDUCTIBLE' },
      { categoryKey: 'UTILITIES', description: 'Internet', amount: '84033.61', taxAmount: '15966', taxTreatment: 'DEDUCTIBLE' },
      { categoryKey: 'SUPPLIES', description: 'Café', amount: '5000' },
      { categoryKey: 'OTHER', description: 'Restaurante', amount: '100000', taxAmount: '8000' },
      { categoryKey: 'OTHER', description: 'Recibo mixto', amount: '100000', taxAmount: '12000', taxTreatment: 'DEDUCTIBLE' }
    ])
    const rows = await expectPeriod('2026-08-01', '2026-08-31', 37966)

    expect(rows).toEqual([
      { taxCode: 'IVA_5', reason: 'Gastos', base: 200000, tax: 10000, deductible: 10000, nonRecoverable: 0 },
      { taxCode: 'IVA_19', reason: 'Gastos', base: 84033.61, tax: 15966, deductible: 15966, nonRecoverable: 0 },
      { taxCode: 'SIN_IMPUESTO', reason: 'Gastos', base: 5000, tax: 0, deductible: 0, nonRecoverable: 0 },
      { taxCode: 'INC_8', reason: 'Gastos', base: 100000, tax: 8000, deductible: 0, nonRecoverable: 8000 },
      { taxCode: 'OTRA_TARIFA', reason: 'Gastos', base: 100000, tax: 12000, deductible: 12000, nonRecoverable: 0 }
    ])
  })

  it('gasto con fecha contable de un mes y anulado en otro', async () => {
    on('2026-09-15')
    const cost = await expense([rent], { accountingDate: '2026-08-20' })

    on('2026-10-01')
    await voidExpense(cost)
    await expectPeriod('2026-08-20', '2026-08-20', 190000)
    await expectPeriod('2026-09-01', '2026-09-30', 0)
    await expectPeriod('2026-10-01', '2026-10-31', -190000)
    // Todo el año: 0 + 0 + 200.260 + 37.966 + 0.
    await expectPeriod('2026-01-01', '2026-12-31', 238226)
  })
})
