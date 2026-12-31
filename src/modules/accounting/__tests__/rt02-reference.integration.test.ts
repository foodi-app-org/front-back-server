/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import {
 EMPTY_REPORT, type Query,reconcile
} from './support/rt02-reconciler'

/**
 * RT-02 (red team contable). Caso de referencia por el camino real (registerSalesStore, cash
 * operations, refunds) sobre SQLite con migraciones reales. Oráculo escrito a mano en centavos:
 * nada se calcula con el motor. Se concilia venta, pago, diario, taxReport, caja,
 * financial.profit (exporte) y profitAndLoss (GraphQL), con un reconciliador SQL independiente.
 */
const STORE = 'store-rt02-it'
const cashier = { id: 'cashier-rt02', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)
const profile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, defaultTaxCode: null, pricesIncludeTax: true, deliveryTaxable: true }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))

jest.setTimeout(180_000)
const at = (iso: string) => jest.setSystemTime(new Date(iso))

jest.useFakeTimers({
  now: new Date('2026-11-30T08:00:00-05:00'),
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
    'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout']
})

const DAY = '2026-11-30'
const NEXT = '2026-12-01'
const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
  refunds: require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(cashier).refunds,
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
  reports: require('../../reports/interfaces/graphql/resolvers/reports.resolver').reportsResolvers,
  accounting: require('../interfaces/graphql/resolvers/accounting.resolver').accountingResolvers,
  ReportDataService: require('../../reports/infrastructure/data/report-data.service').ReportDataService,
  taxReport: require('../../taxes/infrastructure/tax-report.query').loadTaxReport,
  ledger: require('../application/ledger'),
  mappings: require('../application/accounting-mappings'),
  queries: require('../application/accounting-queries'),
  records: require('../application/record-operations'),
  repo: new (require('../../cash_management/infrastructure/repositories/sequelize-cash.repository').SequelizeCashRepository)(STORE)
})
const context = {
  restaurant: STORE,
  User: { id: cashier.id, restaurant: { idStore: STORE } },
  pubsub: { publish: jest.fn(async () => undefined) }
}

type Key = 'IVA19' | 'INC8' | 'EXCL'
const PRODUCTS: Record<Key, { price: number, taxCode: string }> = {
  IVA19: { price: 119000, taxCode: 'IVA_19' },
  INC8: { price: 108000, taxCode: 'INC_8' },
  EXCL: { price: 50000, taxCode: 'IVA_EXCLUIDO' }
}

describe('RT-02 — caso de referencia contable y P&G (SQLite, camino real)', () => {
  // ADR-P10: sales are read through the light-history projections (same column names as before).
  const v = () => (require('../../status_order/infrastructure/persistence/sale-history.views') as typeof import('../../status_order/infrastructure/persistence/sale-history.views')).saleViewsForTenant(t())
  let sessionId: string
  let cashMethodId: string
  let cardMethodId: string
  const ids = {} as Record<Key, string>
  const saleIds: Record<string, string> = {}
  const t = () => sandbox.db.tenant
  const q: Query = async (sql, replacements = {}) =>
    (await sandbox.db.connect().query(sql, { replacements, type: 'SELECT' as never })) as Array<Record<string, unknown>>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const write = (fn: (tx: any) => Promise<any>): Promise<any> => lazy().repo.transaction(fn)
  const big = (v: unknown) => BigInt(String(v ?? '0'))
  /** Saldo (débito − crédito, centavos) por código de cuenta, de TODO el diario o de los asientos de un tipo/rango. */
  const ledgerByCode = async (f: { sourceType?: string, saleId?: string, from?: string, to?: string } = {}) => {
    const rows = await q(`SELECT a."code" AS code, l."debitMinor" AS d, l."creditMinor" AS c FROM "${t()}.journal_entry_lines" l
      JOIN "${t()}.journal_entries" e ON e."id"=l."entryId" JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId"
      WHERE e."idStore"=:store AND (:st IS NULL OR e."sourceType"=:st) AND (:sale IS NULL OR l."saleId"=:sale)
        AND (:from IS NULL OR e."accountingDate">=:from) AND (:to IS NULL OR e."accountingDate"<=:to)`,
    { store: STORE, st: f.sourceType ?? null, sale: f.saleId ?? null, from: f.from ?? null, to: f.to ?? null })
    const out: Record<string, bigint> = {}

    for (const r of rows) out[String(r.code)] = (out[String(r.code)] ?? 0n) + big(r.d) - big(r.c)
    for (const k of Object.keys(out)) if (out[k] === 0n) delete out[k]

    return out
  }
  const entries = async () => q(`SELECT "id","number","sourceType","sourceId","accountingDate","requestHash","idStore","createdBy","reversalOf"
    FROM "${t()}.journal_entries" ORDER BY "number"`)
  const header = async (ref: string) => (await q(`SELECT * FROM ${(await v()).orders} WHERE "pCodeRef"=:ref`, { ref }))[0]
  /** Asientos sintéticos sembrados a propósito (venta legacy con 2895): el reconciliador debe señalarlos. */
  const seeded: { entriesWithoutSale: string[] } = { entriesWithoutSale: [] }
  const cleanReport = async () => expect(await reconcile(q, t(), STORE)).toEqual({ ...EMPTY_REPORT, ...seeded })
  const assertBalanced = async () => {
    const tb = await write(tx => lazy().queries.trialBalance(tx, STORE))

    expect(tb.balanced).toBe(true)
  }
  const sell = (ref: string, key: Key, opts: { card?: boolean, tip?: number, tendered?: number } = {}) => {
    const total = PRODUCTS[key].price
    const due = total + (opts.tip ?? 0)
    const tendered = opts.tendered ?? due

    return lazy().orders.Mutation.registerSalesStore(null, {
      input: [{ pId: ids[key], shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: opts.card ? cardMethodId : cashMethodId, cashSessionId: sessionId,
      change: tendered - due, tip: opts.tip ?? 0, valueDelivery: 0, totalProductsPrice: total,
      paymentInput: opts.card
        ? { methodId: cardMethodId, amountApplied: due.toFixed(2), idempotencyKey: `pay-${ref}`, confirmed: true, authorizationReference: `AUT-${ref}` }
        : { methodId: cashMethodId, amountApplied: due.toFixed(2), cashTendered: tendered.toFixed(2), expectedChange: (tendered - due).toFixed(2), idempotencyKey: `pay-${ref}`, confirmed: true }
    }, context)
  }
  const refundAll = async (ref: string, key: string, idempotencyKey: string) => {
    const preview = await lazy().refunds.preview(ref)
    const line = preview.lines.find((l: { productName: string }) => l.productName === `Producto ${key}`)

    return lazy().refunds.request({ saleReference: ref, scope: 'SELECTED', cashSessionId: sessionId,
      items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'NO_STOCK' }], reason: 'Devolución total', idempotencyKey })
  }
  const graphPL = (from: string, to: string) => lazy().reports.Query.profitAndLoss(null, { from, to }, context)
  const exportPL = (from: string, to: string) => new (lazy().ReportDataService)(t()).build('financial.profit', from, to, 'America/Bogota')
  const tax = (day: string) => lazy().taxReport(STORE, new Date(`${day}T00:00:00-05:00`), new Date(`${day}T23:59:59-05:00`))
  const family = (report: { totals: { byFamily: Array<{ family: string, netTax: number }> } }, f: string) =>
    report.totals.byFamily.find(x => x.family === f)?.netTax ?? 0
  const expectedCash = async () => BigInt((await lazy().cash.operations.getSession(sessionId)).expectedBalanceMinor)
  /** Recaudo neto: movimiento de las cuentas de cobro en asientos de venta/devolución. */
  const collected = async (from = DAY, to = DAY) => {
    const sale = await ledgerByCode({ sourceType: 'SALE_PAYMENT', from, to })
    const refund = await ledgerByCode({ sourceType: 'REFUND_PAYMENT', from, to })

    return (sale['1105'] ?? 0n) + (sale['138095'] ?? 0n) + (refund['1105'] ?? 0n) + (refund['138095'] ?? 0n)
  }

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()
    const register = await cash.operations.saveRegister({
      code: 'CAJA-1', name: 'Caja principal', defaultFloat: '200000.00', minimumFloat: '0.00',
      closingTolerance: '0.00', blindCountRequired: false, active: true
    })
    const methods = await cash.financialMethodReader.findAll(STORE)

    cashMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    cardMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CARD').payId
    sessionId = (await cash.operations.open({
      registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 4 }],
      source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashMethodId, cardMethodId]
    })).id
    for (const [key, p] of Object.entries(PRODUCTS) as Array<[Key, typeof PRODUCTS[Key]]>) {
      const row = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({
        pName: `Producto ${key}`, pCode: `P-${key}`, ProPrice: p.price, pState: 1, idStore: STORE,
        manageStock: false, stock: 0, taxCode: p.taxCode, priceIncludesTax: true
      })

      ids[key] = String(row.get('pId'))
    }
  })
  afterAll(async () => {
    jest.useRealTimers()
    await sandbox.teardown()
  })

  it('apertura: 200.000 desde tesorería (Dr 1105 / Cr 11050502), no es ingreso', async () => {
    expect(await ledgerByCode()).toEqual({ '1105': 20000000n, '11050502': -20000000n })
  })

  it('ventas del caso: IVA19 119.000 (efectivo), INC8 108.000 (tarjeta), excluida 50.000 + propina 10.000 (efectivo, entrega 70.000)', async () => {
    at('2026-11-30T10:00:00-05:00')
    expect(await sell('S-IVA', 'IVA19')).toMatchObject({ success: true })
    at('2026-11-30T10:05:00-05:00')
    expect(await sell('S-INC', 'INC8', { card: true })).toMatchObject({ success: true })
    at('2026-11-30T10:10:00-05:00')
    expect(await sell('S-EXC', 'EXCL', { tip: 10000, tendered: 70000 })).toMatchObject({ success: true })
    for (const ref of ['S-IVA', 'S-INC', 'S-EXC']) saleIds[ref] = String((await header(ref)).stPId)

    // Un asiento por venta, cuenta económica exacta. El cambio (10.000) no entra: solo 60.000 a caja.
    expect(await ledgerByCode({ saleId: saleIds['S-IVA'] })).toEqual({ '1105': 11900000n, '4135': -10000000n, '2408': -1900000n })
    expect(await ledgerByCode({ saleId: saleIds['S-INC'] })).toEqual({ '138095': 10800000n, '4135': -10000000n, '2495': -800000n })
    expect(await ledgerByCode({ saleId: saleIds['S-EXC'] })).toEqual({ '1105': 6000000n, '4135': -5000000n, '28150501': -1000000n })

    // Metadatos de cada asiento: tipo, origen = id del pago, fecha civil de Bogotá, tienda, autor.
    const pays = await q(`SELECT "id","saleId","amountAppliedMinor","settlementAmountMinor" FROM "${t()}.sale_payments" WHERE "direction"='COLLECTION' ORDER BY "createdAt"`)

    expect(pays.map(p => [String(p.amountAppliedMinor), String(p.settlementAmountMinor)]))
      .toEqual([['11900000', '11900000'], ['10800000', '10800000'], ['6000000', '6000000']])
    const es = (await entries()).filter(e => e.sourceType === 'SALE_PAYMENT')

    expect(es.map(e => [e.sourceId, e.accountingDate, e.idStore, e.createdBy])).toEqual(pays.map(p => [p.id, DAY, STORE, cashier.id]))
  })

  it('gasto operativo 20.000 (SUPPLIER_PAYMENT → OPERATING_EXPENSES): Dr 5195 / Cr 1105', async () => {
    at('2026-11-30T11:00:00-05:00')
    await lazy().cash.operations.move({ sessionId, type: 'SUPPLIER_PAYMENT', amount: '20000.00', reason: 'Servicio de aseo', reference: 'F-9', idempotencyKey: 'sup-1', accountingConcept: 'OPERATING_EXPENSES' })
    expect(await ledgerByCode({ sourceType: 'CASH_MOVEMENT' })).toEqual({ '5195': 2000000n, '1105': -2000000n })
  })

  it('cifras de referencia ANTES de la devolución: diario, caja, taxReport, exporte y GraphQL', async () => {
    // Balance de comprobación completo, escrito a mano.
    expect(await ledgerByCode()).toEqual({
      '1105': 35900000n, '138095': 10800000n, '11050502': -20000000n, '4135': -25000000n,
      '2408': -1900000n, '2495': -800000n, '28150501': -1000000n, '5195': 2000000n
    })
    await assertBalanced()
    // Ventas 277.000 = suma de netTotal de las ventas; recaudo 287.000 (incluye propina).
    const nets = await Promise.all(['S-IVA', 'S-INC', 'S-EXC'].map(async r => Math.round(Number((await header(r)).netTotal) * 100)))

    expect(nets.reduce((a, b) => a + b, 0)).toBe(27700000)
    expect(await collected()).toBe(28700000n)
    // Caja física de la sesión = cuenta 1105.
    expect(await expectedCash()).toBe(35900000n)

    const report = await tax(DAY)

    expect(family(report, 'IVA')).toBe(19000)
    expect(family(report, 'INC')).toBe(8000)
    expect(report.reconciliation?.balanced).toBe(true)

    const pl = await graphPL(DAY, DAY)

    expect(pl).toMatchObject({
      operatingRevenue: '250000.00', salesReturns: '0.00', netRevenue: '250000.00', costOfSales: '0.00', costRecorded: false,
      expenses: '20000.00', operatingProfit: '230000.00', otherIncome: '0.00', netProfit: '230000.00', grossMargin: null,
      incomplete: true, incompleteReasons: ['sin costo de ventas']
    })
    const xp = await exportPL(DAY, DAY)
    const row = (label: RegExp) => xp.rows.find((r: { line: string }) => label.test(r.line))?.amount

    expect(row(/^Ingresos operacionales \(/)).toBe(250000)
    expect(row(/^Gastos/)).toBe(-20000)
    expect(row(/^Ingresos menos gastos registrados/)).toBe(230000)
    expect(xp.summary.find((s: { label: string }) => s.label === 'Ingresos menos gastos registrados (sin costo de ventas)').value).toBe(230000)
    expect(xp.summary.find((s: { label: string }) => s.label === 'Resultado incompleto').value).toBe('Sí: sin costo de ventas')
    expect(xp.summary.find((s: { label: string }) => s.label === 'Margen bruto').value).toBe('No disponible')
    expect(xp.note).toMatch(/Sin costo registrado/)
    await cleanReport()
  })

  it('RT-02-01: sin costo registrado, el P&G NO debe rotular la diferencia como utilidad definitiva', async () => {
    const xp = await exportPL(DAY, DAY)
    const labels: string[] = xp.rows.map((r: { line: string }) => r.line)
    const summary: string[] = xp.summary.map((s: { label: string }) => s.label)

    // Oráculo del brief: sin costo, "Utilidad bruta"/"Utilidad del periodo" no se presentan como cifra definitiva.
    expect([...labels, ...summary].filter(l => /^Utilidad/.test(l))).toEqual([])
  })

  it('devolución total de la venta con IVA: Dr 4175 100.000 + Dr 2408 19.000 / Cr 1105 119.000', async () => {
    at('2026-11-30T18:00:00-05:00')
    const refund = await refundAll('S-IVA', 'IVA19', 'rf-iva')

    expect(refund.status).toBe('COMPLETED')
    expect(refund.amountMinor).toBe('11900000')
    expect(await ledgerByCode({ sourceType: 'REFUND_PAYMENT' })).toEqual({ '4175': 10000000n, '2408': 1900000n, '1105': -11900000n })
    const rp = await q(`SELECT "id" FROM "${t()}.sale_payments" WHERE "direction"='REFUND'`)
    const re = (await entries()).filter(e => e.sourceType === 'REFUND_PAYMENT')

    expect(re.map(e => [e.sourceId, e.accountingDate])).toEqual([[rp[0].id, DAY]])
  })

  it('cifras de referencia DESPUÉS de la devolución', async () => {
    expect(await ledgerByCode()).toEqual({
      '1105': 24000000n, '138095': 10800000n, '11050502': -20000000n, '4135': -25000000n, '4175': 10000000n,
      '2495': -800000n, '28150501': -1000000n, '5195': 2000000n
    })
    await assertBalanced()
    expect(await collected()).toBe(16800000n)
    expect(await expectedCash()).toBe(24000000n)
    const report = await tax(DAY)

    expect(family(report, 'IVA')).toBe(0)
    expect(family(report, 'INC')).toBe(8000)
    expect(report.reconciliation?.balanced).toBe(true)
    const pl = await graphPL(DAY, DAY)

    expect(pl).toMatchObject({
      operatingRevenue: '250000.00', salesReturns: '100000.00', netRevenue: '150000.00', expenses: '20000.00',
      operatingProfit: '130000.00', netProfit: '130000.00', grossMargin: null, costRecorded: false, incomplete: true
    })
    const xp = await exportPL(DAY, DAY)

    expect(xp.rows.find((r: { line: string }) => r.line === 'Ingresos operacionales netos').amount).toBe(150000)
    expect(xp.rows.find((r: { line: string }) => r.line === 'Ingresos menos gastos registrados (sin costo de ventas)').amount).toBe(130000)
    await cleanReport()
  })

  it('fecha contable de Bogotá: venta a las 23:30 del 30-nov (04:30Z del 1-dic) cae el 30-nov', async () => {
    at('2026-11-30T23:30:00-05:00')
    expect(await sell('S-LATE', 'EXCL')).toMatchObject({ success: true })
    saleIds['S-LATE'] = String((await header('S-LATE')).stPId)
    const e = (await entries()).at(-1)!

    expect([e.sourceType, e.accountingDate]).toEqual(['SALE_PAYMENT', DAY])
    expect((await graphPL(DAY, DAY)).netProfit).toBe('180000.00')
    expect((await graphPL(NEXT, NEXT)).netProfit).toBe('0.00')
  })

  describe('replay', () => {
    it('repetir el mismo registerSalesStore no duplica asiento ni cambia hash', async () => {
      const before = await entries()

      at('2026-12-01T09:00:00-05:00')
      await sell('S-IVA', 'IVA19').catch(() => null)
      expect(await entries()).toEqual(before)
    })

    it('el mismo movimiento (misma clave) no duplica; con otra clasificación es conflicto y no cambia el hash', async () => {
      const before = await entries()

      await lazy().cash.operations.move({ sessionId, type: 'SUPPLIER_PAYMENT', amount: '20000.00', reason: 'Servicio de aseo', reference: 'F-9', idempotencyKey: 'sup-1', accountingConcept: 'OPERATING_EXPENSES' }).catch(() => null)
      await expect(lazy().cash.operations.move({ sessionId, type: 'SUPPLIER_PAYMENT', amount: '20000.00', reason: 'Servicio de aseo', reference: 'F-9', idempotencyKey: 'sup-1', accountingConcept: 'SUPPLIER_ADVANCES' }))
        .rejects.toBeTruthy()
      expect(await entries()).toEqual(before)
      // A nivel de diario: re-contabilizar el movimiento con otra clasificación es conflicto.
      const mv = (await q(`SELECT * FROM "${t()}.cash_movements" WHERE "idempotencyKey"='sup-1'`))[0]
      const facts = { id: mv.id, sessionId: mv.sessionId, type: 'SUPPLIER_PAYMENT', direction: 'OUT', amountMinor: String(mv.amountMinor), actorId: cashier.id, createdAt: String(mv.createdAt) }

      await expect(write(tx => lazy().records.recordCashMovement(tx, STORE, { ...facts, accountingConcept: 'SUPPLIER_ADVANCES' })))
        .rejects.toMatchObject({ code: 'ACCOUNTING_IDEMPOTENCY_CONFLICT' })
      const same = await write(tx => lazy().records.recordCashMovement(tx, STORE, { ...facts, accountingConcept: 'OPERATING_EXPENSES' }))

      expect(same.replayed).toBe(true)
      expect(await entries()).toEqual(before)
    })

    it('reprocesar tras un fallo: la transacción fallida no deja asiento ni consume número', async () => {
      const before = await entries()
      const draft = { sourceType: 'ADJUSTMENT', sourceId: 'rt02-retry', accountingDate: NEXT, description: 'x', createdBy: 'u',
        lines: [{ concept: 'OPERATING_EXPENSES', debitMinor: 100n, creditMinor: 0n }, { concept: 'COLLECTION_CASH', debitMinor: 0n, creditMinor: 100n }] }

      await expect(write(async tx => { await lazy().ledger.postEntry(tx, STORE, draft); throw new Error('boom') })).rejects.toThrow('boom')
      expect(await entries()).toEqual(before)
      const ok = await write(tx => lazy().ledger.postEntry(tx, STORE, draft))

      expect(ok.number).toBe(Number(before.at(-1)!.number) + 1)
      const again = await write(tx => lazy().ledger.postEntry(tx, STORE, draft))

      expect([again.replayed, again.id]).toEqual([true, ok.id])
      // Limpieza contable del evento sintético (no altera días de referencia).
      await write(tx => lazy().ledger.postEntry(tx, STORE, { ...draft, sourceId: 'rt02-retry-undo', lines: [
        { concept: 'OPERATING_EXPENSES', debitMinor: 0n, creditMinor: 100n }, { concept: 'COLLECTION_CASH', debitMinor: 100n, creditMinor: 0n }] }))
    })
  })

  describe('mapeos R7.10', () => {
    const accounts = () => write(tx => lazy().queries.listAccounts(tx, STORE))
    const remap = (concept: string, accountId: string) =>
      write(tx => lazy().mappings.updateAccountingMapping(tx, STORE, 'owner', { concept, accountId, reason: 'RT-02' }))
    const bySystem = async (key: string) => (await accounts()).find((a: { systemKey: string }) => a.systemKey === key)
    const insertAccount = (id: string, code: string, type: string, active: boolean) =>
      sandbox.db.connect().query(`INSERT INTO "${t()}.accounting_accounts" ("id","idStore","code","name","type","normalSide","systemKey","active","createdAt","updatedAt")
        VALUES (:id,:store,:code,:name,:type,:side,NULL,:active,:at,:at)`, { replacements: { id, store: STORE, code, name: `Cuenta ${code}`, type,
        side: type === 'INCOME' || type === 'LIABILITY' ? 'CREDIT' : 'DEBIT', active: active ? 1 : 0, at: new Date().toISOString() } })

    it('cuenta inexistente y cuenta desactivada se rechazan sin cambiar el mapeo', async () => {
      await insertAccount('rt02-off', '4199', 'INCOME', false)
      const before = await accounts()

      await expect(remap('SALES_REVENUE', 'no-existe')).rejects.toMatchObject({ code: 'ACCOUNTING_ACCOUNT_NOT_FOUND' })
      await expect(remap('SALES_REVENUE', 'rt02-off')).rejects.toMatchObject({ code: 'ACCOUNTING_ACCOUNT_INACTIVE' })
      expect(await accounts()).toEqual(before)
    })

    it('conceptos protegidos y cuenta compartida se rechazan', async () => {
      const other = await bySystem('OTHER_INCOME')
      const bank = await bySystem('BANK')
      const delivery = await bySystem('DELIVERY_REVENUE')
      const vat = await bySystem('TAXES_PAYABLE')
      const capital = await bySystem('CUSTOMER_ADVANCES')

      for (const [concept, acc] of [['TAX_PAYABLE_VAT', capital], ['TAX_PAYABLE_INC', vat], ['TIPS_PAYABLE', capital], ['COLLECTION_CASH', bank],
        ['SALES_RETURNS', other], ['CASH_ROUNDING', await bySystem('CARD_FEES')], ['UNCLASSIFIED_CHARGES', capital]] as Array<[string, { id: string }]>) {
        await expect(remap(concept, acc.id)).rejects.toMatchObject({ code: 'ACCOUNTING_CONCEPT_PROTECTED' })
      }
      await expect(remap('SALES_REVENUE', delivery.id)).rejects.toMatchObject({ code: 'ACCOUNTING_ACCOUNT_IN_USE' })
      await expect(remap('SALES_REVENUE', vat.id)).rejects.toMatchObject({ code: 'ACCOUNTING_MAPPING_TYPE' })
    })

    it('remapeo tras ventas históricas: el histórico y el P&G del periodo pasado no cambian; volver a la cuenta por defecto', async () => {
      const plBefore = await graphPL(DAY, DAY)
      const histBefore = await ledgerByCode({ to: DAY })
      const hashesBefore = (await entries()).map(e => e.requestHash)
      const other = await bySystem('OTHER_INCOME')

      await remap('SALES_REVENUE', other.id)
      at('2026-12-01T10:00:00-05:00')
      expect(await sell('S-REMAP', 'EXCL')).toMatchObject({ success: true })
      const sale = String((await header('S-REMAP')).stPId)

      expect(await ledgerByCode({ saleId: sale })).toEqual({ '1105': 5000000n, '4295': -5000000n })
      // Pasado intacto, nuevo periodo: el 4295 se clasifica como venta (operacional), no como "otros ingresos".
      expect(await graphPL(DAY, DAY)).toEqual(plBefore)
      expect(await ledgerByCode({ to: DAY })).toEqual(histBefore)
      expect((await entries()).slice(0, hashesBefore.length).map(e => e.requestHash)).toEqual(hashesBefore)
      expect(await graphPL(NEXT, NEXT)).toMatchObject({ operatingRevenue: '50000.00', otherIncome: '0.00' })
      // Volver a la cuenta por defecto siempre se permite y el P&G sigue igual.
      const revenue = await bySystem('SALES_REVENUE')

      await remap('SALES_REVENUE', revenue.id)
      expect(await graphPL(DAY, DAY)).toEqual(plBefore)
      expect(await graphPL(NEXT, NEXT)).toMatchObject({ operatingRevenue: '50000.00', otherIncome: '0.00' })
      const changes = await q(`SELECT "concept","actorId","reason" FROM "${t()}.accounting_mapping_changes" ORDER BY "createdAt"`)

      expect(changes).toEqual([{ concept: 'SALES_REVENUE', actorId: 'owner', reason: 'RT-02' }, { concept: 'SALES_REVENUE', actorId: 'owner', reason: 'RT-02' }])
      await cleanReport()
    })

    it('cuenta mapeada desactivada después: la venta falla completa (sin pago huérfano)', async () => {
      await insertAccount('rt02-x', '5196', 'EXPENSE', true)
      await remap('OPERATING_EXPENSES', 'rt02-x')
      await sandbox.db.connect().query(`UPDATE "${t()}.accounting_accounts" SET "active"=0 WHERE "id"='rt02-x'`)
      const before = await entries()

      await expect(lazy().cash.operations.move({ sessionId, type: 'EXPENSE', amount: '1000.00', reason: 'x', reference: 'x', idempotencyKey: 'exp-off' }))
        .rejects.toMatchObject({ code: 'ACCOUNTING_ACCOUNT_INACTIVE' })
      expect(await entries()).toEqual(before)
      expect(await q(`SELECT 1 FROM "${t()}.cash_movements" WHERE "idempotencyKey"='exp-off'`)).toEqual([])
      await remap('OPERATING_EXPENSES', (await bySystem('OPERATING_EXPENSES')).id)
      await cleanReport()
    })

    it('reclasificación 2895: mayor que el saldo, dos seguidas, replay con otro contenido', async () => {
      // Venta legacy con cargo sin dueño (el camino actual no lo genera: se siembra en el diario).
      const legacy = await write(tx => lazy().ledger.postEntry(tx, STORE, { sourceType: 'SALE_PAYMENT', sourceId: 'rt02-legacy', accountingDate: NEXT, description: 'legacy', createdBy: 'u',
        lines: [{ concept: 'COLLECTION_CASH', debitMinor: 800000n, creditMinor: 0n }, { concept: 'SALES_REVENUE', debitMinor: 0n, creditMinor: 300000n },
          { concept: 'UNCLASSIFIED_CHARGES', debitMinor: 0n, creditMinor: 500000n }] }))

      seeded.entriesWithoutSale = [legacy.id]
      const rc = (key: string, amountMinor: bigint, target = 'DELIVERY_REVENUE') =>
        write(tx => lazy().mappings.reclassifyUnclassifiedCharges(tx, STORE, 'owner', { target, amountMinor, reason: 'RT-02', idempotencyKey: key }))

      await expect(rc('k0', 500001n)).rejects.toMatchObject({ code: 'ACCOUNTING_RECLASS_EXCEEDS_BALANCE' })
      await expect(rc('k0', 0n)).rejects.toMatchObject({ code: 'ACCOUNTING_RECLASS_AMOUNT' })
      await expect(rc('k0', -1n)).rejects.toMatchObject({ code: 'ACCOUNTING_RECLASS_AMOUNT' })
      await expect(rc('k0', 1n, 'SALES_REVENUE')).rejects.toMatchObject({ code: 'ACCOUNTING_RECLASS_TARGET' })
      await rc('k1', 300000n)
      await expect(rc('k2', 300000n, 'TIPS_PAYABLE')).rejects.toMatchObject({ code: 'ACCOUNTING_RECLASS_EXCEEDS_BALANCE' })
      await rc('k2', 200000n, 'TIPS_PAYABLE')
      await expect(rc('k3', 1n)).rejects.toMatchObject({ code: 'ACCOUNTING_RECLASS_EXCEEDS_BALANCE' })
      // Replay del mismo ajuste: mismo asiento; con otro importe o destino: conflicto.
      const n = (await entries()).length

      await rc('k1', 300000n)
      await expect(rc('k1', 300001n)).rejects.toMatchObject({ code: 'ACCOUNTING_IDEMPOTENCY_CONFLICT' })
      await expect(rc('k1', 300000n, 'TIPS_PAYABLE')).rejects.toMatchObject({ code: 'ACCOUNTING_IDEMPOTENCY_CONFLICT' })
      expect((await entries()).length).toBe(n)
      expect((await ledgerByCode({ from: NEXT }))['2895']).toBeUndefined()
      await assertBalanced()
    })

    it('sin finance.update (contexto RBAC real) no se remapea ni reclasifica; con finance.update sí', async () => {
      const readOnly = { ...context, access: { idStore: STORE, isOwner: false, permissions: { finance: ['read'] } } }
      const updater = { ...context, access: { idStore: STORE, isOwner: false, permissions: { finance: ['read', 'update'] } } }
      const other = await bySystem('OTHER_INCOME')
      const before = await accounts()
      const m = lazy().accounting.Mutation
      const denied = async (p: Promise<unknown>) => {
        const error = await p.then(() => null, (e: unknown) => e) as { message?: string, extensions?: { code?: string }, code?: string } | null

        expect(error).not.toBeNull()
        expect(`${error?.code} ${error?.extensions?.code} ${error?.message}`).toMatch(/FORBIDDEN|permiso/)
      }

      await denied(m.updateAccountingMapping(null, { input: { concept: 'SALES_REVENUE', accountId: other.id, reason: 'x' } }, readOnly))
      await denied(m.reclassifyUnclassifiedCharges(null, { input: { target: 'DELIVERY_REVENUE', amount: '1.00', reason: 'x', idempotencyKey: 'perm' } }, readOnly))
      expect(await accounts()).toEqual(before)
      const ok = await m.updateAccountingMapping(null, { input: { concept: 'OPERATING_EXPENSES', accountId: (await bySystem('CARD_FEES')).id, reason: 'x' } }, updater)

      expect(ok.find((a: { systemKey: string }) => a.systemKey === 'CARD_FEES').concepts).toEqual(['OPERATING_EXPENSES'])
      await m.updateAccountingMapping(null, { input: { concept: 'OPERATING_EXPENSES', accountId: (await bySystem('OPERATING_EXPENSES')).id, reason: 'x' } }, updater)
    })
  })

  describe('reconciliador independiente: detecta cada anomalía sembrada', () => {
    it('limpio sobre todo lo generado', async () => { await cleanReport() })

    it('siembra anomalías (solo en este sandbox) y las detecta por categoría', async () => {
      const exec = (sql: string, r: Record<string, unknown> = {}) => sandbox.db.connect().query(sql, { replacements: r })
      // SQLite: los triggers de inmutabilidad impiden UPDATE/DELETE; se siembra solo con INSERT.
      const now = new Date().toISOString()
      const cash = (await bySystemRaw('CASH'))
      const rev = (await bySystemRaw('SALES_REVENUE'))
      const vat = (await bySystemRaw('TAXES_PAYABLE'))

      async function bySystemRaw (key: string) { return String((await q(`SELECT "id" FROM "${t()}.accounting_accounts" WHERE "systemKey"=:key`, { key }))[0].id) }
      let num = Number((await entries()).at(-1)!.number) + 1000
      const entry = async (id: string, sourceType: string, sourceId: string, lines: Array<[string, number, number, Record<string, string | null>?]>, store = STORE, reversalOf: string | null = null) => {
        await exec(`INSERT INTO "${t()}.journal_entries" ("id","idStore","number","sourceType","sourceId","requestHash","accountingDate","description","currency","status","reversalOf","createdBy","createdAt","postedAt")
          VALUES (:id,:store,:num,:st,:sid,'h',:d,'rt02','COP','POSTED',:rev,'u',:now,:now)`, { id, store, num: num++, st: sourceType, sid: sourceId, d: NEXT, rev: reversalOf, now })
        let n = 1

        for (const [acc, d, c, dims] of lines) {
          await exec(`INSERT INTO "${t()}.journal_entry_lines" ("id","idStore","entryId","lineNo","accountId","debitMinor","creditMinor","saleId","paymentId")
            VALUES (:id,:store,:e,:n,:acc,:d,:c,:sale,:pay)`, { id: `${id}-l${n}`, store, e: id, n: n++, acc, d, c, sale: dims?.saleId ?? null, pay: dims?.paymentId ?? null })
        }
      }
      const sale = saleIds['S-INC']
      const pay = String((await q(`SELECT "id" FROM "${t()}.sale_payments" WHERE "saleId"=:sale`, { sale }))[0].id)

      // 2. asiento de venta sin cobro; 9. duplicado del cobro de S-INC; 4. IVA sin documento.
      await entry('rt02-ghost', 'SALE_PAYMENT', 'pago-fantasma', [[cash, 100, 0, { saleId: 'venta-x' }], [rev, 0, 100, { saleId: 'venta-x' }]])
      await entry('rt02-dup', 'SALE_PAYMENT', 'dup-' + pay, [[cash, 100, 0, { saleId: sale, paymentId: pay }], [vat, 0, 100, null as never]])
      // 8. otro tenant; 10. descuadrado.
      await entry('rt02-foreign', 'ADJUSTMENT', 'foreign', [[cash, 100, 0], [rev, 0, 100]], 'otra-tienda')
      await entry('rt02-unbal', 'ADJUSTMENT', 'unbal', [[cash, 100, 0], [rev, 0, 99]])
      // 6. asiento de movimiento sin movimiento.
      await entry('rt02-mv', 'CASH_MOVEMENT', 'mov-fantasma', [[cash, 100, 0], [rev, 0, 100]])
      // 3. pago sin venta; 5. devolución sin asiento (pago REFUND confirmado sin REFUND_PAYMENT).
      const base = (await q(`SELECT * FROM "${t()}.sale_payments" WHERE "id"=:pay`, { pay }))[0]
      const clone = async (id: string, patch: Record<string, unknown>) => {
        const row = { ...base, ...patch, id, idempotencyKey: `rt02-${id}`, requestHash: `rt02-${id}` }
        const cols = Object.keys(row)

        await exec(`INSERT INTO "${t()}.sale_payments" (${cols.map(c => `"${c}"`).join(',')}) VALUES (${cols.map(c => `:${c}`).join(',')})`, row)
          .catch((e: Error & { original?: Error }) => { throw new Error(`clone ${id}: ${e.original?.message ?? e.message}`) })
      }

      await exec('PRAGMA foreign_keys=OFF')
      await clone('rt02-orphan-pay', { saleId: 'venta-inexistente', direction: 'REFUND', originalPaymentId: pay, amountAppliedMinor: 0, settlementAmountMinor: 0, cashTenderedMinor: null, cashChangeMinor: null, payId: base.payId })
      await clone('rt02-refund-noentry', { direction: 'REFUND', originalPaymentId: pay, amountAppliedMinor: 100, settlementAmountMinor: 100, cashTenderedMinor: null, cashChangeMinor: null })
      // 7. venta rechazada con asiento vivo.
      // The line state of a sale lives in sale_index (ADR-P3).
      await exec(`UPDATE "${t()}.sale_index" SET "pSState"='5' WHERE "saleId"=:sale`, { sale: saleIds['S-EXC'] })
      // 4b. Ya no se puede sembrar un desglose fiscal sin venta: en el historial ligero sale_tax referencia a su
      // venta con clave foránea dentro de la partición (ADR-P10), así que esa anomalía es imposible por construcción.
      const taxRow = null

      await exec('PRAGMA foreign_keys=ON')

      const r = await reconcile(q, t(), STORE)

      expect(r.entriesWithoutSale).toEqual(expect.arrayContaining(['rt02-ghost', ...seeded.entriesWithoutSale]))
      expect(r.duplicates).toEqual(expect.arrayContaining([`payment:${pay}`, `sale:${sale}`]))
      expect(r.taxesWithoutDocument).toEqual(expect.arrayContaining(['ledger:rt02-dup-l2', ...(taxRow ? ['snapshot:venta-sin-doc'] : [])]))
      expect(r.otherTenant).toEqual(['account:rt02-foreign-l1', 'account:rt02-foreign-l2', 'entry:rt02-foreign'])
      expect(r.unbalancedEntries).toEqual(['rt02-unbal'])
      expect(r.movementsWithoutSource).toEqual(['entry:mov-fantasma'])
      expect(r.paymentsWithoutSale).toEqual(['rt02-orphan-pay'])
      expect(r.refundsWithoutEntry).toEqual(['rt02-refund-noentry'])
      expect(r.cancelledSalesWithEntry).toEqual([saleIds['S-EXC']])
      expect(r.paymentAmountMismatch).toEqual([pay])
      expect(r.salesWithoutEntry).toEqual([])
    })
  })
})
