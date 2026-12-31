/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Correcciones de ventas cobradas por el camino real. Tras cada caso se exige lo mismo: libro cuadrado, integridad
 * contable sin hallazgos, caja = 1105, inventario = 1435, y la ganancia del día igual al estado de resultados.
 */
const STORE = 'store-corrections-it'
const OWNER = 'owner-sc'
const CASHIER = 'cashier-sc'
const PASSWORD = 'Clave-segura-1'
const sandbox = createTenantSandbox(STORE, { id: OWNER })
const profile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, vatResponsible: true, defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: true }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))
jest.setTimeout(300_000)
jest.useFakeTimers({
  now: new Date('2026-03-02T09:00:00-05:00'),
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout']
})

const PERMS = { dashboard: ['read'], orders: ['read', 'create', 'update', 'approve'], finance: ['read', 'approve', 'create', 'update'], refunds: ['read', 'create'], purchases: ['read', 'update', 'approve'], suppliers: ['update'], inventory: ['create', 'update', 'approve'], products: ['read', 'create', 'update'] }
const contextOf = (id: string) => ({ restaurant: STORE, User: { id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) }, access: { idStore: STORE, isOwner: id === OWNER, eId: null, role: null, permissions: PERMS } })
const owner = contextOf(OWNER)
const cashier = contextOf(CASHIER)

type Ctx = typeof owner
const actorOf = (id: string) => ({ id, storeId: STORE, rbac: { isOwner: id === OWNER, employeeId: null, roleId: null, permissions: PERMS } })
const lazy = () => ({
  cash: (id = OWNER) => require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(actorOf(id)),
  refunds: (id = OWNER) => require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(actorOf(id)).refunds,
  cancellations: require('../../sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory(actorOf(OWNER)),
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
  purchases: require('../../purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers,
  parties: require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers,
  recipes: new (require('../../recipes/infrastructure/recipe.repository').SequelizeRecipeRepository)(STORE),
  reports: require('../../reports/interfaces/graphql/resolvers/reports.resolver').reportsResolvers,
  dashboard: require('../../dashboard_commercial/interfaces/graphql/resolvers/dashboard-commercial.resolver').dashboardCommercialResolvers,
  sales: require('../../sales/interfaces/graphql/resolvers/sales.resolver').salesResolvers,
  corrections: require('../interfaces/graphql/resolvers/sale-corrections.resolver').saleCorrectionsResolvers
})

interface Line { p: string, qty: number, extras?: number, free?: boolean }
interface Sold { lineId: string, productId: string, name: string, quantity: number, free: boolean, extras: Array<{ extraId: string, quantity: number }> }

describe('Corrección de ventas cobradas', () => {
  const t = () => sandbox.db.tenant
  const q = async (sql: string, replacements: Record<string, unknown> = {}) => (await sandbox.db.connect().query(sql, { replacements, type: 'SELECT' as never })) as Array<Record<string, any>>
  const ids: Record<string, string> = {}
  const registers: string[] = []
  let supplierId = ''; let cashId = ''; let transferId = ''; let cardId = ''; let n = 0
  let day = '2026-03-02'
  const clock = (time: string) => { jest.setSystemTime(new Date(`${day}T${time}:00-05:00`)) }
  const newDay = (days = 1) => { const next = new Date(`${day}T12:00:00Z`)

 next.setUTCDate(next.getUTCDate() + days); day = next.toISOString().slice(0, 10); clock('10:00') }
  /** Turno nuevo con base en billetes de 50.000. */
  const openSession = async (who = OWNER, bills = 2, methods = [cashId, transferId, cardId], register = registers[who === OWNER ? 0 : 1]) => {
    const { operations } = lazy().cash(who); const previous = await operations.previousFloat(register)
    const kept = Number(previous?.retainedMinor ?? 0) > 0

    return String((await operations.open({ registerId: register, details: [{ denominationMinor: '5000000', quantity: bills }], source: kept ? 'PREVIOUS_SESSION' : 'TREASURY', ...(kept ? { previousSessionId: previous.id, notes: 'Cambio de base' } : { reference: 'Base' }), idempotencyKey: `open-${++n}-key`, selectedPaymentMethodIds: methods })).id)
  }
  const sessionOf = async (id: string) => (await q(`SELECT * FROM "${t()}.cash_sessions" WHERE "id"=:id`, { id }))[0]
  /** Cierra contando `variance` pesos de más o de menos. */
  const closeSession = async (id: string, who = OWNER, variance = 0) => {
    const { operations } = lazy().cash(who); let s = await sessionOf(id); let rest = Number(s.expectedBalanceMinor) + variance * 100
    const details: Array<{ denominationMinor: string, quantity: number }> = []

    for (const d of [5000000, 2000000, 1000000, 500000, 200000, 100000, 50000, 20000, 10000, 5000]) { const quantity = Math.floor(rest / d)

 if (quantity) details.push({ denominationMinor: String(d), quantity }); rest -= quantity * d }
    await operations.begin(id, Number(s.version)); s = await sessionOf(id)
    await operations.count({ sessionId: id, phase: 'CLOSING', version: Number(s.version), details: details.length ? details : [{ denominationMinor: '5000', quantity: 0 }], idempotencyKey: `count-${++n}-key`, confirmedZero: true })
    if (variance) await lazy().cash(OWNER).operations.approve({ sessionId: id, version: Number((await sessionOf(id)).version), reason: 'Diferencia revisada' })
    await operations.finalize({ sessionId: id, version: Number((await sessionOf(id)).version), retained: '0.00', destination: 'Caja fuerte', confirmedTransfer: true, idempotencyKey: `fin-${++n}-key` })
    expect((await sessionOf(id)).status).toBe('CLOSED')
  }
  const newProduct = async (key: string, price: number, taxCode: string, managed = true, extraPrice?: number) => {
    const row = await sandbox.db.models.Product.schema(t()).create({ pName: key, pCode: key, ProPrice: price, pState: 1, idStore: STORE, manageStock: managed, stock: 0, taxCode, priceIncludesTax: true })

    ids[key] = String(row.get('pId'))
    if (extraPrice !== undefined) {
      const extra = await sandbox.db.models.ProductExtra.schema(t()).create({ pId: ids[key], extraName: `Extra ${key}`, extraPrice, exState: 1, state: 1, manageStock: true, stock: 0, idStore: STORE })

      ids[`${key}+`] = String(extra.get('exPid'))
    }
  }
  const setPrice = async (key: string, price: number) => { await sandbox.db.models.Product.schema(t()).update({ ProPrice: price }, { where: { pId: ids[key] } }) }
  const buy = async (p: string, qty: number, unitPrice: string, extra = false, taxCode = 'IVA_EXCLUIDO') => {
    expect(await lazy().purchases.Mutation.registerDirectPurchase(null, { idempotencyKey: `buy-${++n}-key`, input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber: String(5000 + n), issueDate: day, dueDate: '2026-12-30',
      lines: [{ unitType: extra ? 'EXTRA' : 'PRODUCT', unitId: ids[p], qty, unitPrice, taxCode, destination: taxCode === 'IVA_19' ? 'TAXED' : 'EXCLUDED' }] } }, owner)).toMatchObject({ success: true })
  }
  const sell = async (session: string, lines: Line[], due: number, extra: Record<string, unknown> = {}, method = cashId, ctx: Ctx = owner) => {
    const ref = `SC-${++n}`; const cash = method === cashId; const merchandise = due - Number(extra.tip ?? 0)
    const paid = Number(extra.paid ?? due); const rounding = extra.rounding

 delete extra.paid; delete extra.rounding
    const input = {
      input: lines.map((l, i) => ({ pId: ids[l.p], shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}-${i}`, cantProducts: l.qty, comments: '', dataOptional: [], ...(l.free ? { free: true } : {}),
        dataExtra: l.extras ? [{ pId: ids[l.p], exPid: ids[`${l.p}+`], exState: 1, extraName: 'Extra', extraPrice: 1, quantity: l.extras }] : [] })),
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: method, cashSessionId: session, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: merchandise,
      paymentInput: { methodId: method, amountApplied: due.toFixed(2), idempotencyKey: `pay-${ref}`, confirmed: true, ...(cash ? { cashTendered: paid.toFixed(2), expectedChange: '0.00', ...(rounding ? { cashRounding: rounding } : {}) } : {}) }, ...extra
    }
    const r = await lazy().orders.Mutation.registerSalesStore(null, input, ctx)

    expect({ success: r.success, message: r.success ? '' : r.message }).toEqual({ success: true, message: '' })

    return ref
  }
  const view = async (reference: string, ctx: Ctx = owner) => await lazy().corrections.Query.saleForCorrection(null, { saleReference: reference }, ctx as never)
  /** Borrador que deja la venta igual; `edit` cambia, quita (null) o agrega. */
  const content = async (reference: string, edit: { lines?: (line: Sold) => Partial<Sold> & { removed?: string } | null, dropped?: string, added?: Line[], discount?: { type: string, value: number } | null, rounding?: string } = {}, ctx: Ctx = owner) => {
    const sale = await view(reference, ctx)
    const kept: unknown[] = []; const removed: unknown[] = []

    for (const line of sale.lines as Sold[]) {
      const next = edit.lines ? edit.lines(line) : {}

      if (next === null) removed.push({ lineId: line.lineId, removed: edit.dropped ?? 'RESTOCK' })
      else kept.push({ lineId: line.lineId, quantity: line.quantity, free: line.free, extras: line.extras.map(e => ({ extraId: e.extraId, quantity: e.quantity })), ...next })
    }

    return { kind: 'CONTENT', kept, removed, added: (edit.added ?? []).map(l => ({ productId: ids[l.p], quantity: l.qty, free: l.free === true, extras: l.extras ? [{ extraId: ids[`${l.p}+`], quantity: l.extras }] : [] })),
      discount: edit.discount === undefined ? (sale.discountType ? { type: sale.discountType, value: sale.discountValue } : null) : edit.discount, ...(edit.rounding ? { rounding: edit.rounding } : {}) }
  }
  const quote = async (saleReference: string, cashSessionId: string, draft: unknown, ctx: Ctx = owner) => await lazy().corrections.Query.quoteSaleCorrection(null, { input: { saleReference, cashSessionId, draft } }, ctx as never)
  const blockers = async (...args: Parameters<typeof quote>) => (await quote(...args)).quote.blockers.map((b: { code: string }) => b.code)
  const request = async (saleReference: string, cashSessionId: string, draft: unknown, ctx: Ctx = owner, hash?: string) => {
    const preview = hash ? { hash } : await quote(saleReference, cashSessionId, draft, ctx)

    return await lazy().corrections.Mutation.requestSaleCorrection(null, { input: { saleReference, cashSessionId, draft, reasonCode: 'OTHER', reason: 'Error del cajero', quoteHash: preview.hash, idempotencyKey: `req-${++n}-key` } } as never, ctx as never)
  }
  const approve = async (c: { id: string, quoteHash: string }, ctx: Ctx = owner, password = PASSWORD, login: string | null = `${OWNER}@test.local`) => await lazy().corrections.Mutation.approveSaleCorrection(null, { input: { id: c.id, quoteHash: c.quoteHash, login, password } }, ctx as never)
  const apply = async (c: { id: string }, ctx: Ctx = owner, moneyConfirmed = true) => await lazy().corrections.Mutation.applySaleCorrection(null, { id: c.id, moneyConfirmed }, ctx as never)
  const correct = async (reference: string, session: string, draft: unknown, ctx: Ctx = owner) => {
    const preview = await quote(reference, session, draft, ctx)

 expect(preview.quote.blockers).toEqual([]); const units = await stocks()
    const c = await request(reference, session, draft, ctx, preview.hash)

 await approve(c, ctx); const done = await apply(c, ctx)

 expect(done.status).toBe('APPLIED'); await healthy()
    // Lo que se prometió del inventario es lo que se movió, unidad por unidad.
    const now = await stocks(); const moved = Object.keys(now).map(name => ({ name, delta: now[name] - units[name] })).filter(row => row.delta !== 0)

    expect(moved.sort((a, b) => a.name.localeCompare(b.name))).toEqual(preview.quote.inventory.map(({ name, delta }: { name: string, delta: number }) => ({ name, delta }))); expect(done.quote.inventory).toEqual(preview.quote.inventory)

    return { ...done, preview: preview.quote }
  }
  const stocks = async (): Promise<Record<string, number>> => Object.fromEntries((await q(`SELECT "pName" AS n,"stock" AS s FROM "${t()}.product_models" UNION ALL SELECT "extraName","stock" FROM "${t()}.products_extras"`)).map(row => [row.n, Number(row.s)]))
  const expected = async (session: string) => Number((await sessionOf(session)).expectedBalanceMinor) / 100
  const stock = async (key: string) => Number(key.endsWith('+') ? (await q(`SELECT "stock" FROM "${t()}.products_extras" WHERE "exPid"=:id`, { id: ids[key] }))[0].stock : (await q(`SELECT "stock" FROM "${t()}.product_models" WHERE "pId"=:id`, { id: ids[key] }))[0].stock)
  const layer = async (key: string) => { const [row] = await q(`SELECT "qtyOnHand","valueMinor" FROM "${t()}.inventory_cost_layers" WHERE "unitId"=:id`, { id: ids[key] })

 return [Number(row?.qtyOnHand ?? 0), row?.valueMinor == null ? null : Number(row.valueMinor) / 100] }
  const account = async (code: string, on?: string) => Number((await q(`SELECT COALESCE(SUM(l."debitMinor"-l."creditMinor"),0) AS v FROM "${t()}.journal_entry_lines" l JOIN "${t()}.journal_entries" e ON e."id"=l."entryId" JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId" WHERE a."code"=:code ${on ? 'AND e."accountingDate"=:on' : ''}`, { code, on: on ?? null }))[0].v) / 100
  const profit = async (on = day) => {
    const trend = await lazy().dashboard.Query.getDashboardSalesTrend(null, { filter: { preset: 'custom', from: on, to: on }, metrics: ['gross_profit', 'net_sales', 'revenue_ex_tax'] }, owner)
    const [gross, net] = trend.metrics.map((m: { value: number }) => m.value)
    const pl = await lazy().reports.Query.profitAndLoss(null, { from: on, to: on }, owner)

    expect(Number(pl.grossProfit)).toBe(gross ?? Number(pl.grossProfit))

    return { gross, net }
  }
  /** Fotografía de todo lo que una corrección no puede tocar. */
  const frozen = async (reference: string, session: string) => {
    const [sale] = await q(`SELECT "saleId" FROM "${t()}.sale_index" WHERE "pCodeRef"=:reference`, { reference })

    return JSON.stringify([await sessionOf(session), await q(`SELECT * FROM "${t()}.cash_movements" WHERE "sessionId"=:session ORDER BY "sequence"`, { session }), await q(`SELECT * FROM "${t()}.cash_counts" WHERE "sessionId"=:session`, { session }),
      await q(`SELECT DISTINCT e.* FROM "${t()}.journal_entries" e JOIN "${t()}.journal_entry_lines" l ON l."entryId"=e."id" WHERE l."saleId"=:id AND e."sourceType" IN ('SALE_PAYMENT','SALE_COST') ORDER BY e."number"`, { id: sale.saleId })])
  }
  const healthy = async () => {
    const { accountingIntegrityChecks, EMPTY_INTEGRITY } = require('../../accounting/infrastructure/accounting-integrity')
    const { saleHistoryViewsFor } = require('../../status_order/infrastructure/persistence/sale-history.views')
    const T = (name: string) => `"${t()}.${name}"`; const run = async (sql: string, r: Record<string, unknown> = {}) => await q(sql, r)
    const { inventoryValueMismatch, ...integrity } = await accountingIntegrityChecks(run, T, await saleHistoryViewsFor(STORE, run, T), STORE)

    expect({ ...integrity, inventoryValueMismatch }).toEqual(EMPTY_INTEGRITY)
    const [ledger] = await q(`SELECT SUM("debitMinor")-SUM("creditMinor") AS d FROM ${T('journal_entry_lines')}`)

 expect(Number(ledger.d)).toBe(0)
    const { reconcile, EMPTY_REPORT } = require('../../accounting/__tests__/support/rt02-reconciler')

 expect(await reconcile(run, t(), STORE)).toEqual(EMPTY_REPORT)
    // Efectivo en libros = lo esperado en las cajas abiertas (lo cerrado se trasladó a caja fuerte).
    const [open] = await q(`SELECT COALESCE(SUM("expectedBalanceMinor"),0) AS v FROM ${T('cash_sessions')} WHERE "status"<>'CLOSED'`)

 expect(await account('1105')).toBe(Number(open.v) / 100)
    for (const { id } of await q(`SELECT "id" FROM ${T('cash_sessions')}`)) expect({ id, issues: (await lazy().cash().operations.report(id)).issues }).toEqual({ id, issues: [] })
  }

  beforeAll(async () => {
    await sandbox.setup()
    const bcrypt = require('bcryptjs')
    const { models } = sandbox.db

    await models.User.schema('public').update({ password: await bcrypt.hash(PASSWORD, 4), name: 'Dueño' }, { where: { id: OWNER } })
    await models.User.schema('public').create({ id: CASHIER, email: `${CASHIER}@test.local`, name: 'Cajera', password: await bcrypt.hash('otra-clave', 4) })
    const { SequelizeUserSecurityRepository } = require('@modules/auth/infrastructure/repositories/sequelize-user-security.repository')

    for (const id of [OWNER, CASHIER]) await new SequelizeUserSecurityRepository().markPasswordSet(id, new Date())
    supplierId = (await lazy().parties.Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Andina', isSupplier: true, isCustomer: false, paymentTermDays: 30 }, profile: { vatResponsible: true, validFrom: '2026-01-01' } }, owner)).thirdParty.id
    const { operations, financialMethodReader } = lazy().cash()

    for (const code of ['CAJA-1', 'CAJA-2']) registers.push((await operations.saveRegister({ code, name: code, defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })).id)
    const methods = await financialMethodReader.findAll(STORE); const of = (kind: string) => methods.find((m: { financialKind: string }) => m.financialKind === kind)?.payId

    cashId = of('CASH'); transferId = of('BANK_TRANSFER'); cardId = of('CARD') ?? of('DIGITAL_WALLET')
    await newProduct('Camisa', 11900, 'IVA_19'); await newProduct('Pan', 5000, 'IVA_EXCLUIDO', true, 1000); await newProduct('Servicio', 8000, 'IVA_EXCLUIDO', false); await newProduct('Arroz', 3000, 'IVA_EXCLUIDO'); await newProduct('Bandeja', 20000, 'IVA_EXCLUIDO', false)
    await buy('Camisa', 100, '6000', false, 'IVA_19'); await buy('Pan', 100, '2000'); await buy('Pan+', 60, '400', true); await buy('Arroz', 100, '1000')
    await lazy().recipes.save(ids.Bandeja, [{ ingredientId: ids.Arroz, qty: 3 }], OWNER)
  })
  afterAll(async () => { jest.useRealTimers(); await sandbox.teardown() })

  let main = ''

  it('tablero: la versión reemplazada va a CORREGIDAS y la vigente sigue concluida; cambiar solo el medio de pago no la mueve', async () => {
    const column = async (reference: string) => {
      const [sale] = await q(`SELECT "idStatus" FROM "${t()}.sale_index" WHERE "pCodeRef"=:reference`, { reference })

      return { status: sale.idStatus, column: await lazy().sales.Type.StoreOrders.boardColumnId({ pCodeRef: reference, idStore: STORE, idStatus: sale.idStatus, boardStatusId: null }, null, { ...owner }) }
    }
    const session = await openSession()

    try {
      const ref = await sell(session, [{ p: 'Pan', qty: 2 }], 10000)
      const done = await correct(ref, session, await content(ref, { lines: () => ({ quantity: 1 }) })); const again = await correct(done.resultReference, session, await content(done.resultReference, { discount: { type: 'AMOUNT', value: 1000 } }))

      expect([(await column(ref)).column, (await column(done.resultReference)).column]).toEqual(['CORRECTED', 'CORRECTED'])

      const current = await column(again.resultReference)

      expect(current.column).toBe(current.status)

      const paid = await sell(session, [{ p: 'Pan', qty: 1 }], 5000, {}, transferId)

      await correct(paid, session, { kind: 'PAYMENT', methodId: cashId })
      const same = await column(paid)

      expect(same.column).toBe(same.status)
      expect(await correctionRowsRead([ref])).toBe(1)
    } finally {
      await closeSession(session)
    }
  })

  /** Correcciones que lee `byReferences` para esas ventas: solo las suyas, no las de todo el comercio. */
  const correctionRowsRead = async (references: string[]): Promise<number> => {
    const { SequelizeSalesFactsRepository } = await import('../../sales/infrastructure/repositories/sequelize-sales-facts.repository')
    const { SequelizeCashRepository } = await import('../../cash_management/infrastructure/repositories/sequelize-cash.repository')
    const cash = new SequelizeCashRepository(STORE); const bind = cash.bind.bind(cash); let read = 0

    cash.bind = transaction => {
      const port = bind(transaction)

      return { ...port, query: async <T>(sql: string, params?: Record<string, unknown>) => {
        const rows = await port.query<T>(sql, params)

        if (sql.includes('sale_corrections')) read += rows.length

        return rows
      } }
    }
    await new SequelizeSalesFactsRepository(STORE, cash).byReferences(references)

    return read
  }

  it('actividad del comercio: una corrección no se anuncia como devolución ni gasta el límite; el historial de la venta sí la conserva', async () => {
    const activity = async (args: { limit: number, saleReference?: string }) => (await lazy().sales.Query.getFinancialActivity(null, args, owner)).map((item: { kind: string, saleReference: string }) => [item.kind, item.saleReference])
    const session = await openSession()

    try {
      const returned = await sell(session, [{ p: 'Pan', qty: 1 }], 5000)

      await lazy().refunds().request({ saleReference: returned, scope: 'FULL_REMAINING', cashSessionId: session, defaultDisposition: 'RESTOCK', reason: 'Cliente', idempotencyKey: `rf-${++n}-key` })
      clock('09:05')

      const ref = await sell(session, [{ p: 'Pan', qty: 2 }], 10000)

      await correct(ref, session, await content(ref, { lines: () => ({ quantity: 1 }) }))
      expect((await activity({ limit: 50 })).filter(([, reference]: string[]) => [returned, ref].includes(reference))).toEqual([['REFUND_COMPLETED', returned]])
      expect(await activity({ limit: 1 })).toEqual([['REFUND_COMPLETED', returned]])
      expect(await activity({ limit: 50, saleReference: ref })).toEqual([['REFUND_COMPLETED', ref]])
    } finally {
      await closeSession(session)
    }
  })

  describe('Medio de pago', () => {
    it('caja abierta, efectivo → transferencia: baja el efectivo esperado y el libro lo pasa a bancos', async () => {
      main = await openSession(); const ref = await sell(main, [{ p: 'Pan', qty: 2 }], 10000); const before = await expected(main); const today = await profit()
      const done = await correct(ref, main, { kind: 'PAYMENT', methodId: transferId })

      expect(done.preview).toMatchObject({ settlement: 'ORIGINAL_OPEN', cashDeltaMinor: '-1000000', customerDeltaMinor: '0' })
      expect(await expected(main)).toBe(before - 10000); expect(await profit()).toEqual(today)
      const after = await view(ref)

 expect(after).toMatchObject({ paymentMethodId: transferId, paymentKind: 'BANK_TRANSFER' }); expect(after.versions).toHaveLength(1)
      // Y de vuelta: transferencia → efectivo.
      await correct(ref, main, { kind: 'PAYMENT', methodId: cashId }); expect(await expected(main)).toBe(before)
    })
    it('entre medios sin efectivo no toca la caja', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000, {}, transferId); const before = await expected(main)

      expect((await correct(ref, main, { kind: 'PAYMENT', methodId: cardId })).preview.settlement).toBe('NON_CASH'); expect(await expected(main)).toBe(before)
    })
    it('redondeo: exige decir cuánto se recibió y lo lleva a su cuenta', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 4970, { discount: { type: 'AMOUNT', value: 30 } }, transferId)

      expect(await blockers(ref, main, { kind: 'PAYMENT', methodId: cashId })).toEqual(['CORRECTION_ROUNDING_REQUIRED'])
      const before = await expected(main); const rounding = await account('5395')

 await correct(ref, main, { kind: 'PAYMENT', methodId: cashId, rounding: 'DOWN' })
      expect(await expected(main)).toBe(before + 4950); expect(await account('5395') - rounding).toBe(20)
      await correct(ref, main, { kind: 'PAYMENT', methodId: transferId }); expect([await expected(main), await account('5395')]).toEqual([before, rounding])
    })
    it('la caja no alcanza: no se puede sacar efectivo que ya no está', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 2 }], 10000); const all = await expected(main)

      await lazy().cash().operations.move({ sessionId: main, type: 'CASH_DROP', amount: (all - 5000).toFixed(2), reason: 'Traslado', reference: 'Caja fuerte', idempotencyKey: `drop-${++n}-key` })
      const preview = await quote(ref, main, { kind: 'PAYMENT', methodId: transferId })

 expect(preview.quote.blockers).toEqual([{ code: 'CORRECTION_DRAWER_SHORT', message: expect.stringContaining('faltan $ 5.000') }])
      await expect(request(ref, main, { kind: 'PAYMENT', methodId: transferId }, owner, preview.hash)).rejects.toMatchObject({ extensions: { code: 'CORRECTION_DRAWER_SHORT' } })
      await lazy().cash().operations.move({ sessionId: main, type: 'MANUAL_IN', amount: '200000.00', reason: 'Ingreso', reference: 'Caja fuerte', idempotencyKey: `in-${++n}-key` })
      await correct(ref, main, { kind: 'PAYMENT', methodId: transferId })
    })
    it('después de corregir, la devolución sale por el medio correcto', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000, {}, transferId)

 await correct(ref, main, { kind: 'PAYMENT', methodId: cashId })
      const before = await expected(main); const preview = await lazy().refunds().preview(ref)

 expect(preview.paymentKind).toBe('CASH')
      await lazy().refunds().request({ saleReference: ref, scope: 'FULL_REMAINING', cashSessionId: main, reason: 'Prueba', idempotencyKey: `rf-${++n}-key` }); expect(await expected(main)).toBe(before - 5000); await healthy()
      expect(await blockers(ref, main, { kind: 'PAYMENT', methodId: transferId })).toContain('CORRECTION_HAS_REFUNDS')
    })
    it('mismo medio, medio inexistente o no habilitado en ese turno: se rechaza', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000)

 expect(await blockers(ref, main, { kind: 'PAYMENT', methodId: cashId })).toContain('CORRECTION_NO_CHANGES')
      await expect(quote(ref, main, { kind: 'PAYMENT', methodId: 'no-existe' })).rejects.toMatchObject({ extensions: { code: 'CORRECTION_METHOD_NOT_FOUND' } })
      const cashOnly = await openSession(CASHIER, 2, [cashId]); const other = await sell(cashOnly, [{ p: 'Pan', qty: 1 }], 5000, {}, cashId, cashier)

      expect(await blockers(other, cashOnly, { kind: 'PAYMENT', methodId: transferId }, cashier)).toEqual(['CORRECTION_METHOD_NOT_ENABLED']); await closeSession(cashOnly, CASHIER)
    })
    it('caja cerrada con faltante: el arqueo lo explica, sin tocar la caja de hoy ni la cerrada', async () => {
      const closed = await openSession(CASHIER); const ref = await sell(closed, [{ p: 'Pan', qty: 4 }], 20000, {}, cashId, cashier); const second = await sell(closed, [{ p: 'Pan', qty: 1 }], 5000, {}, cashId, cashier)

      await closeSession(closed, CASHIER, -20000); newDay()
      const over = async () => (await q(`SELECT COALESCE(SUM(l."debitMinor"-l."creditMinor"),0) AS v FROM "${t()}.journal_entry_lines" l JOIN "${t()}.accounting_mappings" m ON m."accountId"=l."accountId" WHERE m."concept"='CASH_OVER_SHORT'`))[0].v / 100
      const before = [await expected(main), await over(), await frozen(ref, closed)]; const yesterday = await profit('2026-03-02')
      const done = await correct(ref, main, { kind: 'PAYMENT', methodId: transferId })

 expect(done.preview).toMatchObject({ settlement: 'COUNT', cashDeltaMinor: '0' })
      expect([await expected(main), await over(), await frozen(ref, closed)]).toEqual([before[0], Number(before[1]) - 20000, before[2]]); expect(await profit('2026-03-02')).toEqual(yesterday)
      expect(done.preview.warnings).toEqual([{ code: 'CASH_REPLACED', message: expect.stringMatching(/explica \$ 20\.000 del faltante con el que Cajera cerró/) }, { code: 'PROOF_MISSING', message: expect.any(String) }])
      expect((await lazy().cash().operations.report(closed)).correctionExplainedMinor).toBe('-2000000')
      // Si fue un error, se deshace; y vuelve a quedar sin explicar.
      await correct(ref, main, { kind: 'PAYMENT', methodId: cashId }); expect((await lazy().cash().operations.report(closed)).correctionExplainedMinor).toBe('0'); expect(await over()).toBe(before[1])
      await correct(ref, main, { kind: 'PAYMENT', methodId: transferId, externalReference: `NQ-${n}` })
      // El faltante ya se usó: la segunda no cabe.
      expect(await blockers(second, main, { kind: 'PAYMENT', methodId: transferId })).toEqual(['CORRECTION_COUNT_CONTRADICTS'])
    })
    it('caja cerrada con sobrante: transferencia → efectivo; sin sobrante se rechaza', async () => {
      const closed = await openSession(CASHIER); const ref = await sell(closed, [{ p: 'Pan', qty: 1 }], 5000, {}, transferId, cashier); const second = await sell(closed, [{ p: 'Pan', qty: 1 }], 5000, {}, transferId, cashier)

      await closeSession(closed, CASHIER, 5000); const before = [await expected(main), await frozen(ref, closed)]

      await correct(ref, main, { kind: 'PAYMENT', methodId: cashId }); expect([await expected(main), await frozen(ref, closed)]).toEqual(before)
      expect((await quote(ref, main, { kind: 'PAYMENT', methodId: transferId })).quote.warnings[0].message).toMatch(/sin explicar \$ 5\.000 del sobrante/)
      expect(await blockers(second, main, { kind: 'PAYMENT', methodId: cashId })).toEqual(['CORRECTION_COUNT_CONTRADICTS'])
      // Entre medios sin efectivo el arqueo no opina.
      expect((await correct(second, main, { kind: 'PAYMENT', methodId: cardId })).preview.settlement).toBe('NON_CASH')
    })
    it('después de corregir el medio, la venta se puede cancelar: caja abierta y turno ya cerrado', async () => {
      const cancel = async (ref: string) => await lazy().cancellations.request({ saleReference: ref, reason: 'Desiste', idempotencyKey: `can-${++n}`, disposition: 'RESTOCK', cashSessionId: main, lineDispositions: [] })
      const open = await sell(main, [{ p: 'Pan', qty: 1 }], 5000, {}, transferId)

 await correct(open, main, { kind: 'PAYMENT', methodId: cashId }); const before = await expected(main)

 await cancel(open); expect(await expected(main)).toBe(before - 5000)
      const closed = await openSession(CASHIER); const late = await sell(closed, [{ p: 'Pan', qty: 1 }], 5000, {}, transferId, cashier)

 await closeSession(closed, CASHIER, 5000); await correct(late, main, { kind: 'PAYMENT', methodId: cashId }); await cancel(late); expect(await expected(main)).toBe(before - 10000); await healthy()
    })
    it('caja en conteo: espera a que termine', async () => {
      const counting = await openSession(CASHIER); const ref = await sell(counting, [{ p: 'Pan', qty: 1 }], 5000, {}, cashId, cashier)

      await lazy().cash(CASHIER).operations.begin(counting, Number((await sessionOf(counting)).version)); expect(await blockers(ref, main, { kind: 'PAYMENT', methodId: transferId })).toEqual(['CORRECTION_SESSION_COUNTING'])
      const s = await sessionOf(counting)

 await lazy().cash(CASHIER).operations.count({ sessionId: counting, phase: 'CLOSING', version: Number(s.version), details: [{ denominationMinor: '5000000', quantity: 2 }, { denominationMinor: '500000', quantity: 1 }], idempotencyKey: `c-${++n}-key` })
      await lazy().cash(CASHIER).operations.finalize({ sessionId: counting, version: Number((await sessionOf(counting)).version), retained: '0.00', destination: 'Caja fuerte', confirmedTransfer: true, idempotencyKey: `f-${++n}-key` })
    })
    it('la caja corregida se puede cerrar y su reporte no muestra inconsistencias', async () => {
      const session = await openSession(CASHIER); const a = await sell(session, [{ p: 'Pan', qty: 1 }], 5000, {}, cashId, cashier); const b = await sell(session, [{ p: 'Pan', qty: 1 }], 5000, {}, transferId, cashier)

      await correct(a, session, { kind: 'PAYMENT', methodId: transferId }, cashier); await correct(b, session, { kind: 'PAYMENT', methodId: cashId }, cashier); await closeSession(session, CASHIER); await healthy()
    })
  })

  describe('Contenido', () => {
    it('agrega un descuento: sale solo la diferencia, el inventario no se mueve y la original queda igual', async () => {
      const ref = await sell(main, [{ p: 'Camisa', qty: 2 }, { p: 'Pan', qty: 1, extras: 2 }], 30800); const before = { cash: await expected(main), stock: [await stock('Camisa'), await stock('Pan'), await stock('Pan+')], layers: [await layer('Camisa'), await layer('Pan'), await layer('Pan+')], profit: await profit() }
      const done = await correct(ref, main, await content(ref, { discount: { type: 'AMOUNT', value: 5000 } }))

      expect(done.preview).toMatchObject({ differenceMinor: '-500000', cashDeltaMinor: '-500000', customerDeltaMinor: '-500000', inventory: [] }); expect(done.resultReference).toBe(`${ref}-V2`)
      expect(await expected(main)).toBe(before.cash - 5000); expect({ stock: [await stock('Camisa'), await stock('Pan'), await stock('Pan+')], layers: [await layer('Camisa'), await layer('Pan'), await layer('Pan+')] }).toEqual({ stock: before.stock, layers: before.layers })
      const after = await profit()

 expect(Math.round((after.gross! - before.profit.gross!) * 100)).toBe(Number(done.preview.profitDeltaMinor)); expect(after.net).toBe(before.profit.net - 5000)
      const next = await view(`${ref}-V2`)

 expect(next).toMatchObject({ netMinor: '2580000', discountType: 'AMOUNT', discountValue: 5000 }); expect(next.versions).toHaveLength(1)
    })
    it('quita unidades: vuelven al inventario; dañadas, no', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 3, extras: 3 }], 18000); const [cash, pan, extra] = [await expected(main), await stock('Pan'), await stock('Pan+')]
      const done = await correct(ref, main, await content(ref, { lines: l => ({ quantity: 2, extras: l.extras.map(e => ({ extraId: e.extraId, quantity: 1 })) }) }))

 expect(done.preview.inventory).toEqual([{ unit: `EXTRA:${ids['Pan+']}`, name: 'Extra Pan', delta: 2 }, { unit: `PRODUCT:${ids.Pan}`, name: 'Pan', delta: 1 }])
      expect([await expected(main), await stock('Pan'), await stock('Pan+')]).toEqual([cash - 7000, pan + 1, extra + 2])
      const damaged = await sell(main, [{ p: 'Pan', qty: 3 }], 15000); const left = await stock('Pan')

 await correct(damaged, main, await content(damaged, { lines: () => ({ quantity: 1, removed: 'DAMAGED' }) })); expect(await stock('Pan')).toBe(left)
      // Parte dañada con reparto inexacto: descuento repartido, complementos y redondeo del efectivo.
      const odd = await sell(main, [{ p: 'Pan', qty: 3, extras: 2 }, { p: 'Camisa', qty: 1 }], 21900, { discount: { type: 'AMOUNT', value: 7000 } })

 await correct(odd, main, await content(odd, { lines: l => l.name === 'Pan' ? { quantity: 2, removed: 'DAMAGED', extras: l.extras.map(e => ({ extraId: e.extraId, quantity: 1 })) } : {}, discount: null }))
      const free = await sell(main, [{ p: 'Pan', qty: 2, free: true }, { p: 'Arroz', qty: 1 }], 3000)

 await correct(free, main, await content(free, { lines: l => l.name === 'Pan' ? { quantity: 1, removed: 'DAMAGED' } : {} }))
    })
    it('se daña una unidad y sus complementos siguen: no salen dos veces', async () => {
      const [pan, extra] = [await stock('Pan'), await stock('Pan+')]; const ref = await sell(main, [{ p: 'Pan', qty: 3, extras: 2 }], 17000); const sold = await profit()
      const done = await correct(ref, main, await content(ref, { lines: () => ({ quantity: 1, removed: 'DAMAGED' }) }))

 expect(done.preview.inventory).toEqual([]); expect([await stock('Pan'), await stock('Pan+')]).toEqual([pan - 3, extra - 2]); expect((await profit()).gross).toBe(Math.round((sold.gross! - 10000) * 100) / 100)
      expect(done.preview.changes).toEqual(['Quita 2 × Pan: se dañó, no vuelve al inventario'])
    })
    it('le apagan el control de inventario después de vender: la ganancia no se pierde ni se promete inventario', async () => {
      await newProduct('Gorra', 10000, 'IVA_EXCLUIDO'); await buy('Gorra', 5, '4000'); const ref = await sell(main, [{ p: 'Gorra', qty: 2 }], 20000); const before = (await profit()).gross!

      await sandbox.db.models.Product.schema(t()).update({ manageStock: false }, { where: { pId: ids.Gorra } }); const done = await correct(ref, main, await content(ref, { discount: { type: 'AMOUNT', value: 1000 } }))

 expect(done.preview.inventory).toEqual([]); expect((await profit()).gross).toBe(before - 1000)
    })
    it('cancelar la versión corregida de algo que apagó y volvió a prender su inventario no lo devuelve en $ 0', async () => {
      await newProduct('Bufanda', 10000, 'IVA_EXCLUIDO'); await buy('Bufanda', 5, '4000'); const ref = await sell(main, [{ p: 'Bufanda', qty: 2 }], 20000); const manage = async (manageStock: boolean) => { await sandbox.db.models.Product.schema(t()).update({ manageStock }, { where: { pId: ids.Bufanda } }) }

      await manage(false); await correct(ref, main, await content(ref, { discount: { type: 'AMOUNT', value: 1000 } })); await manage(true)
      await lazy().cancellations.request({ saleReference: `${ref}-V2`, reason: 'Desiste', idempotencyKey: `can-${++n}`, disposition: 'RESTOCK', cashSessionId: main, lineDispositions: [] }); expect(await layer('Bufanda')).toEqual([5, 20000]); await healthy()
    })
    it('si ya existe otra venta con la referencia siguiente, lo dice', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 2 }], 10000)

 await sell(main, [{ p: 'Pan', qty: 1 }], 5000, { pCodeRef: `${ref}-V2` }); expect(await blockers(ref, main, await content(ref, { lines: () => ({ quantity: 1 }) }))).toEqual(['CORRECTION_REFERENCE_TAKEN'])
    })
    it('más complementos solo al precio con el que se vendieron', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1, extras: 1 }], 6000); const more = await content(ref, { lines: l => ({ extras: l.extras.map(e => ({ extraId: e.extraId, quantity: 3 })) }) })

 await correct(ref, main, more)
      const price = async (extraPrice: number) => { await sandbox.db.models.ProductExtra.schema(t()).update({ extraPrice }, { where: { exPid: ids['Pan+'] } }) }

 await price(2000)
      await expect(quote(`${ref}-V2`, main, await content(`${ref}-V2`, { lines: l => ({ extras: l.extras.map(e => ({ extraId: e.extraId, quantity: 4 })) }) }))).rejects.toMatchObject({ extensions: { code: 'CORRECTION_EXTRA_PRICE' } }); await price(1000)
    })
    it('dos devoluciones de una venta redondeada hacia arriba', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 2 }, { p: 'Arroz', qty: 1 }], 12610, { discount: { type: 'PERCENT', value: 3 }, paid: 12650, rounding: 'UP' })

 await correct(ref, main, await content(ref, { lines: l => l.name === 'Pan' ? { quantity: 1, removed: 'DAMAGED' } : {}, discount: null }))
    })
    it('mesa, canal y vendedor siguen siendo los de la venta; el informe por empleado la cuenta una vez, a quien la vendió', async () => {
      const session = await openSession(CASHIER); const ref = await sell(session, [{ p: 'Arroz', qty: 3 }], 9000, {}, cashId, cashier)

 await closeSession(session, CASHIER)
      const [{ partitionKey, saleNo }] = await q(`SELECT "partitionKey","saleNo" FROM "${t()}.sale_index" WHERE "pCodeRef"=:ref`, { ref })
      const sale = `${t()}.${String(require('@shared/infrastructure/persistence/partitioning/partition-registry').physicalPartitionName('sale', partitionKey))}`

      await sandbox.db.connect().query(`UPDATE "${String(sale)}" SET "tableId"='mesa-5',"tableNameSnapshot"='Mesa 5',"channel"=2 WHERE "saleNo"=${String(saleNo)}`)
      const { employeeSalesAnalytics } = require('../../sales/infrastructure/queries/employee-sales-analytics'); const count = async (actorId: string) => JSON.stringify(await employeeSalesAnalytics({ storeId: STORE, actorId, days: 1, timezone: 'America/Bogota', includeRefunds: true })); const [seller, fixer] = [await count(CASHIER), await count(OWNER)]

      await correct(ref, main, await content(ref, { discount: { type: 'AMOUNT', value: 500 } })); expect(await count(OWNER)).toBe(fixer); expect(await count(CASHIER)).not.toBe(seller); expect((JSON.parse(await count(CASHIER)) as { totals?: { sales?: number } }).totals?.sales).toBe((JSON.parse(seller) as { totals?: { sales?: number } }).totals?.sales)
      expect(await q(`SELECT "tableId","channel" FROM "${t()}.sale_index" WHERE "pCodeRef"=:ref`, { ref: `${ref}-V2` })).toEqual([{ tableId: 'mesa-5', channel: 2 }])
    })
    it('agrega y cambia productos: el cliente paga la diferencia; lo que estaba conserva su precio y lo nuevo usa el de hoy', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 2 }], 10000)

 await setPrice('Pan', 6000); const [cash, pan, camisa] = [await expected(main), await stock('Pan'), await stock('Camisa')]
      const done = await correct(ref, main, await content(ref, { added: [{ p: 'Pan', qty: 1 }, { p: 'Camisa', qty: 1 }] }))

 expect(done.preview).toMatchObject({ cashDeltaMinor: '1790000', warnings: [expect.objectContaining({ code: 'CUSTOMER_PRESENT' })] })
      expect([await expected(main), await stock('Pan'), await stock('Camisa')]).toEqual([cash + 17900, pan - 1, camisa - 1]); expect((await view(`${ref}-V2`)).lines.map((l: Sold & { unitPrice: number }) => [l.name, l.quantity, l.unitPrice])).toEqual([['Pan', 2, 5000], ['Pan', 1, 6000], ['Camisa', 1, 11900]])
      // Y se corrige la versión vigente, no la anterior.
      expect(await blockers(ref, main, await content(ref, { discount: { type: 'PERCENT', value: 10 } }))).toContain('CORRECTION_SUPERSEDED')
      expect((await correct(`${ref}-V2`, main, await content(`${ref}-V2`, { lines: l => l.name === 'Camisa' ? null : {} }))).resultReference).toBe(`${ref}-V3`); expect((await view(ref)).versions).toHaveLength(2); await setPrice('Pan', 5000)
    })
    it('el costo de lo que no cambió no se recalcula aunque el proveedor haya subido', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 2 }], 10000)

 await buy('Pan', 10, '9000'); const before = await layer('Pan'); const gross = (await profit()).gross!

      await correct(ref, main, await content(ref, { discount: { type: 'AMOUNT', value: 1000 } })); expect(await layer('Pan')).toEqual(before); expect((await profit()).gross).toBe(gross - 1000)
    })
    it('platos con receta: no descuenta dos veces los insumos; si la receta cambió, se rechaza', async () => {
      const ref = await sell(main, [{ p: 'Bandeja', qty: 2 }, { p: 'Arroz', qty: 1 }], 43000); const rice = [await stock('Arroz'), await layer('Arroz')]

      await correct(ref, main, await content(ref, { discount: { type: 'AMOUNT', value: 3000 } })); expect([await stock('Arroz'), await layer('Arroz')]).toEqual(rice)
      const less = await correct(`${ref}-V2`, main, await content(`${ref}-V2`, { lines: l => l.name === 'Bandeja' ? { quantity: 1 } : {} }))

 expect(less.preview.inventory).toEqual([]); expect(await stock('Arroz')).toBe(rice[0])
      for (const { refundId } of [less]) expect((await require('../../sales_refunds/interfaces/graphql/resolvers/sale-refunds.resolver').saleRefundResolvers.Query.getSaleRefundKardexAudit(null, { refundId }, owner)).issues).toEqual([])
      await lazy().recipes.save(ids.Bandeja, [{ ingredientId: ids.Arroz, qty: 4 }], OWNER); expect(await blockers(`${ref}-V3`, main, await content(`${ref}-V3`, { discount: null }))).toEqual(['CORRECTION_RECIPE_CHANGED'])
    })
    it('sin control de inventario, cortesías e IVA: los totales cuadran', async () => {
      const ref = await sell(main, [{ p: 'Servicio', qty: 1 }, { p: 'Camisa', qty: 1 }], 19900)

 await correct(ref, main, await content(ref, { lines: l => l.name === 'Camisa' ? { free: true } : {} })); expect((await view(`${ref}-V2`)).netMinor).toBe('800000')
      await correct(`${ref}-V2`, main, await content(`${ref}-V2`, { lines: () => ({ free: false }) })); expect((await view(`${ref}-V3`)).netMinor).toBe('1990000')
    })
    it('propina: se queda en la original y solo se corrige la mercancía', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 2 }], 11000, { tip: 1000 }); const before = [await expected(main), await account('2380')]; const done = await correct(ref, main, await content(ref, { lines: () => ({ quantity: 1 }) }))

      expect(done.preview.warnings.map((w: { code: string }) => w.code)).toEqual(['CHARGES_KEPT']); expect([await expected(main), await account('2380')]).toEqual([before[0] - 5000, before[1]])
    })
    it('redondeo del total nuevo y de una venta que ya venía redondeada', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 4970, { discount: { type: 'AMOUNT', value: 30 }, paid: 4950, rounding: 'DOWN' }); const before = await expected(main)

      expect(await blockers(ref, main, await content(ref, { discount: { type: 'AMOUNT', value: 1030 } }))).toEqual(['CORRECTION_ROUNDING_REQUIRED'])
      await correct(ref, main, await content(ref, { discount: { type: 'AMOUNT', value: 1030 }, rounding: 'UP' })); expect(await expected(main)).toBe(before - 4950 + 4000)
    })
    it('si reclasificaron el medio después de vender, no se corrige el contenido: movería toda la venta', async () => {
      const kind = async (payId: string, financialKind: string) => { await sandbox.db.connect().query(`UPDATE "${t()}.payment_methods" SET "financialKind"='${financialKind}' WHERE "payId"='${payId}'`) }
      const [cash, bank] = [await sell(main, [{ p: 'Pan', qty: 2 }], 10000), await sell(main, [{ p: 'Pan', qty: 2 }], 10000, {}, transferId)]; const less = { lines: () => ({ quantity: 1 }) }

      await kind(cashId, 'OTHER'); expect(await blockers(cash, main, await content(cash, less))).toContain('CORRECTION_METHOD_RECLASSIFIED'); await kind(cashId, 'CASH')
      await kind(transferId, 'CASH'); expect(await blockers(bank, main, await content(bank, less))).toContain('CORRECTION_METHOD_RECLASSIFIED'); await kind(transferId, 'BANK_TRANSFER')
    })
    it('lo que lee el propietario no promete un inventario que no vuelve', async () => {
      const ref = await sell(main, [{ p: 'Servicio', qty: 2 }, { p: 'Bandeja', qty: 1 }], 36000)

 expect((await quote(ref, main, await content(ref, { lines: l => l.name === 'Bandeja' ? null : { quantity: 1 } }))).quote.changes.sort()).toEqual(['Quita 1 × Bandeja: ya se preparó, sus insumos no vuelven', 'Quita 1 × Servicio: no lleva inventario'])
    })
    it('un complemento que se quita ya servido no vuelve al inventario; si no se sirvió, sí', async () => {
      const [pan, extra] = [await stock('Pan'), await stock('Pan+')]; const served = await sell(main, [{ p: 'Pan', qty: 1, extras: 2 }], 7000)
      const done = await correct(served, main, await content(served, { lines: () => ({ extras: [], removed: 'NO_STOCK' }) }))

 expect(done.preview.inventory).toEqual([]); expect(done.preview.changes).toEqual(['Extra Pan en Pan: 2 → 0, lo quitado no vuelve al inventario']); expect([await stock('Pan'), await stock('Pan+')]).toEqual([pan - 1, extra - 2])
      const back = await sell(main, [{ p: 'Pan', qty: 1, extras: 2 }], 7000)

 expect((await correct(back, main, await content(back, { lines: () => ({ extras: [] }) }))).preview.inventory).toEqual([{ unit: `EXTRA:${ids['Pan+']}`, name: 'Extra Pan', delta: 2 }])
    })
    it('una venta de antes del registro de costos se puede corregir: no hubo cambio de receta', async () => {
      const ref = await sell(main, [{ p: 'Servicio', qty: 1 }], 8000); const [{ saleId }] = await q(`SELECT "saleId" FROM "${t()}.sale_index" WHERE "pCodeRef"=:ref`, { ref })

      for (const { name } of await q('SELECT name FROM sqlite_master WHERE type=\'table\' AND name LIKE \'%sale_cost_line%\' AND sql LIKE \'%"unitId"%\' AND sql LIKE \'%"saleId"%\'')) await sandbox.db.connect().query(`DELETE FROM "${String(name)}" WHERE "saleId"='${String(saleId)}'`)
      expect(await blockers(ref, main, await content(ref, { discount: { type: 'AMOUNT', value: 500 } }))).toEqual([])
    })
    it('corregir hoy una venta de ayer sin costo no deja vacía la ganancia de hoy', async () => {
      const ref = await sell(main, [{ p: 'Servicio', qty: 1 }], 8000)

 newDay(); clock('12:00'); await correct(ref, main, await content(ref, { discount: { type: 'AMOUNT', value: 500 } })); expect(await profit()).toEqual({ gross: -500, net: -500 })
    })
    it('si el cliente paga más por transferencia, la referencia queda en el cobro nuevo; si se le devuelve, en la devolución', async () => {
      const refs = async (reference: string, direction: string) => (await q(`SELECT p."externalReference" AS r FROM "${t()}.sale_payments" p JOIN "${t()}.sale_index" i ON i."saleId"=p."saleId" WHERE i."pCodeRef"=:reference AND p."direction"=:direction`, { reference, direction })).map(row => row.r)
      const up = await sell(main, [{ p: 'Pan', qty: 1 }], 5000, {}, transferId)

 await correct(up, main, { ...await content(up, { added: [{ p: 'Pan', qty: 1 }] }), externalReference: 'NQ-MAS' }); expect([await refs(`${up}-V2`, 'COLLECTION'), await refs(up, 'REFUND')]).toEqual([['NQ-MAS'], [null]])
      const down = await sell(main, [{ p: 'Pan', qty: 2 }], 10000, {}, transferId)

 await correct(down, main, { ...await content(down, { lines: () => ({ quantity: 1 }) }), externalReference: 'NQ-MENOS' }); expect([await refs(`${down}-V2`, 'COLLECTION'), await refs(down, 'REFUND')]).toEqual([[null], ['NQ-MENOS']])
      const same = await sell(main, [{ p: 'Pan', qty: 1 }], 5000)

 expect((await quote(same, main, { kind: 'PAYMENT', methodId: transferId, externalReference: 'NQ-MAS' })).quote.warnings.map((w: { code: string }) => w.code)).toEqual(['CASH_REPLACED', 'PROOF', 'PROOF_REPEATED'])
    })
    it('la original dice cuál es la vigente, y la vigente cuál reemplazó', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 3 }], 15000); const links = async (saleReference: string) => await lazy().corrections.Query.saleVersionLinks(null, { saleReference }, owner as never)

 expect(await links(ref)).toEqual({ replacedBy: null, replaces: null })
      await correct(ref, main, await content(ref, { lines: () => ({ quantity: 2 }) })); await correct(`${ref}-V2`, main, await content(`${ref}-V2`, { lines: () => ({ quantity: 1 }) }))
      expect([await links(ref), await links(`${ref}-V2`), await links(`${ref}-V3`)]).toEqual([{ replacedBy: `${ref}-V3`, replaces: null }, { replacedBy: `${ref}-V3`, replaces: ref }, { replacedBy: null, replaces: `${ref}-V2` }])
    })
    it('transferencia: no toca la caja y la diferencia queda en bancos', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 2 }], 10000, {}, transferId); const before = await expected(main); const done = await correct(ref, main, await content(ref, { lines: () => ({ quantity: 1 }) }))

 expect(done.preview).toMatchObject({ settlement: 'NON_CASH', cashDeltaMinor: '0', customerDeltaMinor: '-500000' }); expect(await expected(main)).toBe(before)
    })
    it('caja de la venta ya cerrada: la diferencia pasa por la caja de hoy y el cierre no cambia', async () => {
      const closed = await openSession(CASHIER); const ref = await sell(closed, [{ p: 'Pan', qty: 4 }], 20000, {}, cashId, cashier)

 await closeSession(closed, CASHIER); const sold = day

 newDay(); clock('11:00')
      const before = [await frozen(ref, closed), await profit(sold)]; const cash = await expected(main); const done = await correct(ref, main, await content(ref, { lines: () => ({ quantity: 3 }) }))

 expect(done.preview.settlement).toBe('CURRENT')
      expect(await expected(main)).toBe(cash - 5000); expect([await frozen(ref, closed), await profit(sold)]).toEqual(before); const [units, value] = await layer('Pan'); const today = await profit()

 expect(today.net).toBe(-5000)
      // El costo de la venta se congeló por las 4 unidades: al repartirlo puede quedar un centavo de diferencia con el promedio.
      expect(Math.abs(today.gross! - (Number(value) / Number(units) - 5000))).toBeLessThanOrEqual(0.0101)
    })
    it('la caja solo cubre la diferencia, no toda la venta; si ni eso alcanza, se rechaza', async () => {
      const closed = await openSession(CASHIER); const ref = await sell(closed, [{ p: 'Pan', qty: 20 }], 100000, {}, cashId, cashier)

 await closeSession(closed, CASHIER)
      const poor = await openSession(CASHIER, 0)

 await lazy().cash(CASHIER).operations.move({ sessionId: poor, type: 'MANUAL_IN', amount: '4000.00', reason: 'Base', idempotencyKey: `mi-${++n}-key` })
      expect(await blockers(ref, poor, await content(ref, { lines: () => ({ quantity: 19 }) }), cashier)).toEqual(['CORRECTION_DRAWER_SHORT'])
      await correct(ref, poor, await content(ref, { discount: { type: 'AMOUNT', value: 4000 } }), cashier); expect(await expected(poor)).toBe(0); await closeSession(poor, CASHIER)
    })
    it('sin existencias para lo agregado: se rechaza en la vista previa y no queda nada', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000); const before = [await expected(main), await stock('Pan')]; const preview = await quote(ref, main, await content(ref, { added: [{ p: 'Pan', qty: 9999 }] }))

 expect(preview.quote.blockers[0].code).toBe('CORRECTION_NOT_REGISTERED')
      expect([await expected(main), await stock('Pan')]).toEqual(before); expect(await q(`SELECT 1 FROM "${t()}.sale_index" WHERE "pCodeRef"=:r`, { r: `${ref}-V2` })).toEqual([]); await healthy()
    })
    it('la versión nueva se puede devolver y cancelar como cualquier venta', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 3 }], 15000)

 await correct(ref, main, await content(ref, { lines: () => ({ quantity: 2 }) })); const pan = await stock('Pan')

      await lazy().cancellations.request({ saleReference: `${ref}-V2`, reason: 'Desiste', idempotencyKey: `can-${++n}`, disposition: 'RESTOCK', cashSessionId: main, lineDispositions: [] }); expect(await stock('Pan')).toBe(pan + 2); await healthy()
      expect(await blockers(`${ref}-V2`, main, await content(ref, {}).then(() => ({ kind: 'PAYMENT', methodId: transferId })))).toEqual(expect.arrayContaining(['CORRECTION_CANCELLED']))
    })
    it('toda en cortesía: devuelve el dinero, la mercancía sale con su costo y se puede deshacer', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000); const before = { cash: await expected(main), pan: await stock('Pan'), arroz: await stock('Arroz') }
      const done = await correct(ref, main, await content(ref, { lines: () => null, added: [{ p: 'Arroz', qty: 1, free: true }], discount: { type: 'PERCENT', value: 2 } }))

      expect(done.preview.warnings).toEqual([expect.objectContaining({ code: 'COURTESY_REFUND', message: expect.stringContaining('5.000') })])
      expect(done.preview.after).toMatchObject({ netMinor: '0', settledMinor: '0' }); expect([await expected(main), await stock('Pan'), await stock('Arroz')]).toEqual([before.cash - 5000, before.pan + 1, before.arroz - 1])
      const v2 = `${ref}-V2`

 expect(await blockers(v2, main, { kind: 'PAYMENT', methodId: transferId })).toContain('CORRECTION_ZERO_SALE')
      const undone = await correct(v2, main, await content(v2, { lines: () => ({ free: false }), discount: null }))

      expect(undone.resultReference).toBe(`${ref}-V3`); expect(await expected(main)).toBe(before.cash - 5000 + Number(undone.preview.after.settledMinor) / 100); expect(Number(undone.preview.after.settledMinor)).toBeGreaterThan(0)
      expect(await stock('Arroz')).toBe(before.arroz - 1)
    })
    it('toda en cortesía por transferencia: no toca la caja, se deshace y también se puede cancelar', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000, {}, transferId); const cash = await expected(main); const pan = await stock('Pan')

      await correct(ref, main, await content(ref, { lines: () => ({ free: true }) })); await correct(`${ref}-V2`, main, await content(`${ref}-V2`, { lines: () => ({ free: false }) })); await correct(`${ref}-V3`, main, await content(`${ref}-V3`, { lines: () => ({ free: true }) }))
      expect([await expected(main), await stock('Pan')]).toEqual([cash, pan])
      const asked = await lazy().cancellations.request({ saleReference: `${ref}-V4`, reason: 'Desiste', idempotencyKey: `can-${++n}`, disposition: 'RESTOCK', cashSessionId: null, lineDispositions: [] })

      await lazy().cancellations.confirmExternal({ refundId: asked.latestCancellationRefund.id, externalReference: null, idempotencyKey: `can-ok-${++n}`, externallyVerified: true }); await healthy(); expect(await stock('Pan')).toBe(pan + 1)
    })
    it('toda en cortesía: con complemento cobrado hay total; con documento electrónico no se deja en cero', async () => {
      const extra = await sell(main, [{ p: 'Pan', qty: 1, extras: 1 }], 6000); const charged = await quote(extra, main, await content(extra, { lines: () => ({ free: true }) }))

      expect(charged.quote).toMatchObject({ blockers: [], warnings: [], after: { netMinor: '100000' } })
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000); const draft = await content(ref, { lines: () => ({ free: true }) })

 expect(await blockers(ref, main, draft)).toEqual([])
      const { FiscalIntentModel } = require('@modules/electronic_invoicing/infrastructure/db/sequelize/models/sequelize-fiscal.models'); const intents = FiscalIntentModel.schema(t())

      await intents.create({ id: 'intent-courtesy', environment: 'TEST', sourceKind: 'SALE', sourceId: ref, reference: ref, status: 'PENDING', docType: null, reasons: null, attempts: 0, nextAttemptAtMs: 0, createdAtMs: 0, updatedAtMs: 0 })
      const blocked = await quote(ref, main, draft)

 await intents.destroy({ where: { id: 'intent-courtesy' } })

      expect(blocked.quote.blockers.map((b: { code: string }) => b.code)).toEqual(['CORRECTION_COURTESY_INVOICED']); expect(blocked.quote.fiscal).toBeNull()
    })
    it('impuesto fijo por unidad: la bolsa cobrada se corrige; de cortesía se bloquea, sola o con el resto cobrado', async () => {
      await newProduct('Bolsa', 200, 'INC_BOLSA', false)
      const unitTax = { code: 'CORRECTION_COURTESY_UNIT_TAX', message: expect.stringMatching(/«Bolsa».*Cóbralo o quítalo/), productId: ids.Bolsa }
      const ref = await sell(main, [{ p: 'Pan', qty: 2 }, { p: 'Bolsa', qty: 2 }], 10400); const cash = await expected(main)
      const bagFree = await content(ref, { lines: line => line.productId === ids.Bolsa ? { free: true } : {} })

      expect((await quote(ref, main, bagFree)).quote.blockers).toEqual([unitTax]); await expect(request(ref, main, bagFree)).rejects.toMatchObject({ extensions: { code: 'CORRECTION_COURTESY_UNIT_TAX' } })
      expect((await quote(ref, main, await content(ref, { lines: () => ({ free: true }) }))).quote.blockers).toEqual([unitTax])
      expect((await quote(ref, main, await content(ref, { added: [{ p: 'Bolsa', qty: 1, free: true }] }))).quote.blockers).toEqual([unitTax]); expect(await expected(main)).toBe(cash)
      // Cobrada: 1 pan (5.000) y 2 bolsas (400, con 146 de impuesto). La versión nueva se puede volver a corregir y devolver.
      const done = await correct(ref, main, await content(ref, { lines: line => line.productId === ids.Pan ? { quantity: 1 } : {} }))

      expect(done.preview.after).toMatchObject({ netMinor: '540000', taxMinor: '14600', settledMinor: '540000' }); expect(await expected(main)).toBe(cash - 5000)
      await correct(`${ref}-V2`, main, await content(`${ref}-V2`, { lines: line => line.productId === ids.Bolsa ? null : {} })); expect(await expected(main)).toBe(cash - 5400)
      // Un impuesto porcentual sobre una cortesía es cero: no estorba. Una tarifa fija en cero, tampoco.
      const shirt = await sell(main, [{ p: 'Pan', qty: 1 }, { p: 'Camisa', qty: 1 }], 16900)

 expect(await blockers(shirt, main, await content(shirt, { lines: line => line.productId === ids.Camisa ? { free: true } : {} }))).toEqual([])
      const { courtesyUnitTaxes } = require('../application/use-cases/content-plan'); const free = (amountPerUnit: number) => ({ productId: 'b', name: 'Bolsa', free: true, terms: { tax: { kind: 'PER_UNIT', amountPerUnit } } })

      expect([courtesyUnitTaxes([free(0)]).length, courtesyUnitTaxes([free(73), free(73)]).length]).toEqual([0, 1])
    })
    it('venta en cero con intención fiscal: nunca tuvo documento, ni avisa nota ni se bloquea', async () => {
      const { FiscalIntentModel } = require('@modules/electronic_invoicing/infrastructure/db/sequelize/models/sequelize-fiscal.models'); const intents = FiscalIntentModel.schema(t())
      const intent = async (reference: string, status: string) => { await intents.create({ id: `intent-${reference}`, environment: 'TEST', sourceKind: 'SALE', sourceId: reference, reference, status, docType: null, reasons: null, attempts: 0, nextAttemptAtMs: 0, createdAtMs: 0, updatedAtMs: 0 }) }
      const ref = await sell(main, [{ p: 'Pan', qty: 2 }], 10000)

 await intent(ref, 'BLOCKED'); const charged = await quote(ref, main, await content(ref, { lines: () => ({ quantity: 1 }) }))

      // Cobrada y bloqueada por otro motivo: se reintenta y puede expedirse, así que sigue contando.
      expect(charged.quote.fiscal).toMatchObject({ code: 'FISCAL_NOTE' }); expect(await blockers(ref, main, await content(ref, { lines: () => ({ free: true }) }))).toEqual(['CORRECTION_COURTESY_INVOICED'])
      await intents.destroy({ where: { reference: ref } }); await correct(ref, main, await content(ref, { lines: () => ({ free: true }) })); const zero = `${ref}-V2`
      const courier = await require('../../delivery/main/factories/delivery-services.factory').DeliveryServicesTenantFactory(STORE).createMethod.execute({ code: 'DOMI', name: 'Domiciliario', mode: 'THIRD_PARTY_COLLECTED', defaultFeeMinor: null, allowFeeOverride: true, active: true }, OWNER)
      const delivered = await sell(main, [{ p: 'Pan', qty: 1, free: true }], 3000, { valueDelivery: 3000, totalProductsPrice: 0, expectedCheckoutTotal: '3000.00', delivery: { methodId: courier.id, customerFee: '3000.00', providerName: 'Moto', expectedRevision: courier.revision } }, transferId)

      for (const status of ['BLOCKED', 'PENDING']) {
        await intent(zero, status); await intent(delivered, status)
        const paid = await quote(zero, main, await content(zero, { lines: () => ({ free: false }) }))

 expect(paid.quote).toMatchObject({ blockers: [], fiscal: null, after: { netMinor: '1000000' } })
        // De cero a cero no se devuelve dinero: sin bloqueo, sin nota y sin aviso de devolución.
        const less = await quote(zero, main, await content(zero, { lines: () => ({ quantity: 1 }) }))

 expect(less.quote).toMatchObject({ blockers: [], warnings: [], fiscal: null, customerDeltaMinor: '0', after: { netMinor: '0' } })
        expect((await quote(delivered, main, { kind: 'PAYMENT', methodId: cardId })).quote).toMatchObject({ blockers: [], fiscal: null }); await intents.destroy({ where: { reference: [zero, delivered] } })
      }
      const cash = await expected(main)

 await correct(zero, main, await content(zero, { lines: () => ({ quantity: 1 }) })); expect(await expected(main)).toBe(cash)
    })
    it('producto de precio cero sin marcar como cortesía: el total en cero sigue bloqueado', async () => {
      await newProduct('Obsequio', 0, 'IVA_EXCLUIDO', false); const ref = await sell(main, [{ p: 'Pan', qty: 1 }, { p: 'Obsequio', qty: 1 }], 5000)

      expect(await blockers(ref, main, await content(ref, { lines: line => line.productId === ids.Pan ? null : {} }))).toEqual(['CORRECTION_ZERO_TOTAL'])
    })
    it('producto o complemento desactivado después de vender: dice cuáles son y deja quitarlos', async () => {
      const productState = async (pState: number) => { await sandbox.db.models.Product.schema(t()).update({ pState }, { where: { pId: ids.Pan } }) }
      const extraState = async (exState: number) => { await sandbox.db.models.ProductExtra.schema(t()).update({ exState }, { where: { exPid: ids['Pan+'] } }) }
      const ref = await sell(main, [{ p: 'Pan', qty: 2, extras: 1 }, { p: 'Servicio', qty: 1 }], 19000)
      const [pan] = (await view(ref)).lines

      expect(pan).toMatchObject({ catalogState: 1, reference: 'Pan', extras: [{ catalogState: 1 }] })
      const less = await content(ref, { discount: { type: 'PERCENT', value: 10 } })

      expect(await blockers(ref, main, less)).toEqual([])
      try {
        await productState(0); await extraState(0)
        expect((await view(ref)).lines[0]).toMatchObject({ catalogState: 0, extras: [{ catalogState: 0 }] })
        expect((await quote(ref, main, less)).quote.blockers).toEqual([
          { code: 'CORRECTION_PRODUCT_UNAVAILABLE', message: expect.stringContaining('desactivado'), productId: ids.Pan },
          { code: 'CORRECTION_EXTRA_UNAVAILABLE', message: expect.stringContaining('eliminado'), productId: ids.Pan, extraId: ids['Pan+'] }
        ])
        await expect(request(ref, main, less)).rejects.toMatchObject({ extensions: { code: 'CORRECTION_PRODUCT_UNAVAILABLE' } })
        await productState(-1); await extraState(1)
        expect((await quote(ref, main, less)).quote.blockers).toEqual([{ code: 'CORRECTION_PRODUCT_UNAVAILABLE', message: expect.stringContaining('ya no está en el catálogo'), productId: ids.Pan }])
        // Quitarlo sí se puede: la venta corregida ya no lo lleva.
        expect(await blockers(ref, main, await content(ref, { lines: line => line.productId === ids.Pan ? null : {} }))).toEqual([])
      } finally { await productState(1); await extraState(1) }
      expect(await blockers(ref, main, less)).toEqual([])
    })
    it('el inventario autorizado es el que se mueve: si cambia la receta o el control, no se aplica nada', async () => {
      await newProduct('Combo', 7000, 'IVA_EXCLUIDO', false); const recipe = async (p: string, qty: number) => { await lazy().recipes.save(ids.Combo, [{ ingredientId: ids[p], qty }], OWNER) }
      const setPan = async (values: Record<string, unknown>) => { await sandbox.db.models.Product.schema(t()).update(values, { where: { pId: ids.Pan } }) }

      await buy('Pan', 20, '2000'); await recipe('Pan', 1); const ref = await sell(main, [{ p: 'Servicio', qty: 1 }], 8000); const draft = await content(ref, { added: [{ p: 'Combo', qty: 1 }] })
      const c = await request(ref, main, draft)

 await approve(c); expect(c.quote.inventory).toEqual([expect.objectContaining({ name: 'Pan', delta: -1 })])
      const state = async () => [await expected(main), await stocks(), await layer('Pan'), await q(`SELECT "pCodeRef" FROM "${t()}.sale_index" ORDER BY "pCodeRef"`), await q(`SELECT COUNT(*) AS n FROM "${t()}.journal_entries"`), (await q(`SELECT "status" FROM "${t()}.sale_corrections" WHERE "id"=:id`, { id: c.id }))[0].status]
      const before = await state()

 expect(before.at(-1)).toBe('APPROVED')
      const rejected = async () => { await expect(apply(c)).rejects.toMatchObject({ extensions: { code: 'CORRECTION_CHANGED' }, message: expect.stringContaining('inventario') }); expect(await state()).toEqual(before) }

      // Más cantidad, otro insumo en la misma cantidad y sin control de inventario: la huella no los ve.
      await recipe('Pan', 2); await rejected(); await recipe('Arroz', 1); await rejected(); await recipe('Pan', 1)
      await setPan({ manageStock: false }); try { await rejected() } finally { await setPan({ manageStock: true }) }
      // Una venta ajena del mismo producto y un cambio de nombre no alteran lo autorizado.
      await sell(main, [{ p: 'Pan', qty: 3 }], 15000); const pan = await stock('Pan')

 await setPan({ pName: 'Pan artesanal' })
      try { expect((await apply(c)).status).toBe('APPLIED') } finally { await setPan({ pName: 'Pan' }) }
      expect(await stock('Pan')).toBe(pan - 1); await healthy()
    })
    it('comparar inventarios: ni el orden ni el nombre importan; lo guardado sin identidad se compara por nombre', () => {
      const { sameInventory } = require('../application/use-cases/content-plan'); const pan = { unit: 'PRODUCT:p', name: 'Pan', delta: -1 }; const rice = { unit: 'PRODUCT:a', name: 'Arroz', delta: -1 }

      expect([sameInventory([pan, rice], [{ ...rice, name: 'Arroz blanco' }, pan]), sameInventory([], []), sameInventory([{ name: 'Pan', delta: -1 }], [pan])]).toEqual([true, true, true])
      expect([sameInventory([pan], [rice]), sameInventory([pan], [{ ...pan, delta: -2 }]), sameInventory([pan], []), sameInventory([], [pan]), sameInventory([{ name: 'Pan', delta: -1 }], [rice])]).toEqual([false, false, false, false, false])
    })
    it('nada que cambiar, venta en cero o borrador incompleto', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000)

 expect(await blockers(ref, main, await content(ref))).toEqual(['CORRECTION_NO_CHANGES']); expect(await blockers(ref, main, await content(ref, { discount: { type: 'PERCENT', value: 100 } }))).toContain('CORRECTION_ZERO_TOTAL')
      await expect(quote(ref, main, { kind: 'CONTENT', kept: [], removed: [], added: [], discount: null })).rejects.toMatchObject({ extensions: { code: 'CORRECTION_EMPTY' } })
      await expect(quote(ref, main, { kind: 'CONTENT', kept: [], removed: [], added: [{ productId: ids.Pan, quantity: 1, free: false, extras: [] }], discount: null })).rejects.toMatchObject({ extensions: { code: 'CORRECTION_INCOMPLETE' } })
      await expect(quote(ref, main, await content(ref, { lines: () => ({ quantity: 2 }) }))).rejects.toMatchObject({ extensions: { code: 'CORRECTION_QUANTITY' } })
    })
  })

  describe('Indicadores', () => {
    const report = async (id: string, from: string, to = from) => (await new (require('../../reports/infrastructure/data/report-data.service').ReportDataService)(t()).build(id, from, to, 'America/Bogota')).rows as Array<Record<string, unknown>>
    const summary = async (from: string, to = from) => Object.fromEntries((await report('sales.summary', from, to)).map(r => [r.metric, Number(r.value)]))
    const board = async (from: string, to = from) => {
      const trend = await lazy().dashboard.Query.getDashboardSalesTrend(null, { filter: { preset: 'custom', from, to, timezone: 'America/Bogota' }, metrics: ['orders', 'gross_sales', 'net_sales', 'refunds', 'sale_corrections', 'corrected_sales', 'units_sold', 'discounts', 'average_ticket'] }, owner)
      const { orders, gross_sales: gross, net_sales: net, refunds, sale_corrections: corrections, corrected_sales: corrected, units_sold: units, discounts, average_ticket: ticket } = Object.fromEntries(trend.metrics.map((m: { id: string, value: number }) => [m.id, m.value]))

      expect([trend.totalGrossOrders, trend.totalGrossRevenue, trend.totalRevenue, trend.totalRefunds, trend.totalUnitsSold, trend.totalDiscounts]).toEqual([orders, gross, net, refunds, units, discounts])
      // El efecto por intervalo suma exactamente el del periodo.
      const points = trend.points as Array<{ corrections: number, correctionCount: number }>

      expect([points.reduce((total, point) => total + Math.round(point.corrections * 100), 0) / 100, points.reduce((total, point) => total + point.correctionCount, 0)]).toEqual([corrections, corrected])
      expect([trend.totalCorrections, trend.totalCorrectedSales]).toEqual([corrections, corrected])

      return { orders, gross, net, refunds, corrections, corrected, units, discounts, ticket }
    }
    const isoDay = () => new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10)

    it('una venta corregida cuenta una vez, con su valor final, aunque se corrija dos veces; no aparece como devolución', async () => {
      newDay(); const at = isoDay(); const year = Number(at.slice(0, 4)); const month = Number(at.slice(5, 7))
      const { SequelizeDashboardCommercialRepository: Board } = require('../../dashboard_commercial/infrastructure/repositories/sequelize.dashboard.repository')
      const monthly = async () => (await new Board(t()).getProductSalesByMonth(ids.Pan, year, 'America/Bogota')).months[month - 1]
      const m0 = await monthly(); const ref = await sell(main, [{ p: 'Pan', qty: 3 }], 15000)
      const one = await correct(ref, main, await content(ref, { lines: () => ({ quantity: 2, removed: 'RESTOCK' }) }))

      expect(await board(at)).toEqual({ orders: 1, gross: 10000, net: 10000, refunds: 0, corrections: -5000, corrected: 1, units: 2, discounts: 0, ticket: 10000 })
      await correct(one.resultReference, main, await content(one.resultReference, { discount: { type: 'PERCENT', value: 10 } }))
      expect(await board(at)).toEqual({ orders: 1, gross: 9000, net: 9000, refunds: 0, corrections: -6000, corrected: 2, units: 2, discounts: 1000, ticket: 9000 })
      expect(await summary(at)).toMatchObject({ 'Ventas originales': 1, 'Ventas devueltas totalmente': 0, 'Ingreso antes de descuentos': 10000, Descuentos: 1000, 'Ventas brutas': 9000, 'Devoluciones del periodo': 0, 'Ventas corregidas': 2, 'Ventas netas': 9000 })
      expect(await report('sales.byDay', at)).toEqual([{ day: at, orders: 1, refunds: 0, total: 9000 }])
      expect(await report('sales.byPaymentMethod', at)).toEqual([expect.objectContaining({ orders: 1, collected: 9000, refunds: 0, total: 9000 })])
      expect((await report('sales.detail', at)).map(r => r.kind).sort()).toEqual(['Venta', 'Venta', 'Venta', 'Versión corregida', 'Versión corregida'])
      const m1 = await monthly()

 expect([m1.unitsSold - m0.unitsSold, m1.grossRevenue - m0.grossRevenue, m1.soldRevenue - m0.soldRevenue, m1.refundedUnits - m0.refundedUnits]).toEqual([2, 10000, 9000, 0])
    })
    it('una devolución del cliente sigue siendo devolución, también sobre la versión corregida', async () => {
      newDay(); const at = isoDay(); const ref = await sell(main, [{ p: 'Pan', qty: 3 }], 15000); const done = await correct(ref, main, await content(ref, { lines: () => ({ quantity: 2, removed: 'RESTOCK' }) }))

      await lazy().refunds().request({ saleReference: done.resultReference, scope: 'FULL_REMAINING', cashSessionId: main, defaultDisposition: 'RESTOCK', reason: 'Otra', idempotencyKey: `r-${++n}-key` })

      expect(await board(at)).toMatchObject({ orders: 1, gross: 10000, net: 0, refunds: 10000, corrections: -5000, corrected: 1, units: 2 })
    })
    it('corregida otro día: el día original no cambia, la diferencia queda en la fecha de la corrección y los días suman el periodo', async () => {
      newDay(); const first = isoDay(); const ref = await sell(main, [{ p: 'Pan', qty: 4 }], 20000); const before = await board(first)

      newDay(); const second = isoDay()

 await correct(ref, main, await content(ref, { lines: () => ({ quantity: 1, removed: 'RESTOCK' }) }))

      expect(await board(first)).toEqual(before); expect(await board(second)).toMatchObject({ orders: 0, gross: -15000, net: -15000, refunds: 0, corrections: -15000, units: -3 })
      expect(await board(first, second)).toMatchObject({ orders: 1, gross: 5000, net: 5000, refunds: 0, units: 1, ticket: 5000 }); await healthy()
      const effective = async (from: string, to = from) => { const rows = await summary(from, to)

 return [rows['Ventas originales'], rows['Ventas efectivas'], rows['Ventas devueltas totalmente']] }

      expect([await effective(first), await effective(second), await effective(first, second)]).toEqual([[1, 1, 0], [0, 0, 0], [1, 1, 0]])
    })
  })

  describe('Seguridad', () => {
    const code = async (work: Promise<unknown>) => await work.then(() => 'OK', (e: { extensions?: { code?: string }, message: string }) => e.extensions?.code ?? e.message)
    const draft = () => ({ kind: 'PAYMENT', methodId: transferId })
    const { authRateLimiter } = { get authRateLimiter () { return require('@shared/infrastructure/security/rate-limiter').authRateLimiter } } as { authRateLimiter: { clear: (keys: string[]) => Promise<void> } }

    it('solo el propietario autoriza, con su clave; nadie más, aunque tenga todos los permisos', async () => {
      const session = await openSession(CASHIER); const ref = await sell(session, [{ p: 'Pan', qty: 1 }], 5000, {}, cashId, cashier); const c = await request(ref, session, draft(), cashier)

      expect(await code(apply(c, cashier))).toBe('CORRECTION_NOT_APPROVED'); expect(await code(approve(c, cashier, 'otra-clave', `${CASHIER}@test.local`))).toBe('CORRECTION_OWNER_DENIED'); expect(await code(approve(c, owner, 'mala'))).toBe('CORRECTION_OWNER_DENIED'); expect(await code(approve(c, cashier, PASSWORD, null))).toBe('CORRECTION_OWNER_DENIED')
      expect(await code(approve({ ...c, quoteHash: 'x'.repeat(64) }, owner))).toBe('CORRECTION_CHANGED')
      // En el equipo del cajero, con las credenciales del propietario.
      await approve(c, cashier); expect(await code(apply(c, owner))).toBe('CORRECTION_FORBIDDEN'); const done = await apply(c, cashier)

 expect(await apply(c, cashier)).toMatchObject({ id: done.id, newPaymentId: done.newPaymentId })
      const [row] = await q(`SELECT * FROM "${t()}.sale_corrections" WHERE "id"=:id`, { id: c.id })

 expect(row).toMatchObject({ requestedBy: CASHIER, approvedBy: OWNER, appliedBy: CASHIER })
      expect((await q(`SELECT "event","actorId" FROM "${t()}.sale_correction_events" WHERE "correctionId"=:id ORDER BY rowid`, { id: c.id })).map(e => [e.event, e.actorId])).toEqual([['REQUESTED', CASHIER], ['APPROVED', OWNER], ['APPLIED', CASHIER]]); await closeSession(session, CASHIER); await healthy()
    })
    it('la bitácora y lo aplicado no se pueden cambiar ni borrar, ni desde la base', async () => {
      const db = sandbox.db.connect()

 for (const sql of [`UPDATE "${t()}.sale_corrections" SET "reason"='x' WHERE "status"='APPLIED'`, `DELETE FROM "${t()}.sale_corrections"`, `UPDATE "${t()}.sale_correction_events" SET "actorId"='x'`, `DELETE FROM "${t()}.sale_correction_events"`, `INSERT INTO "${t()}.sale_corrections" SELECT * FROM "${t()}.sale_corrections" WHERE "status"='APPLIED' LIMIT 1`]) expect(await db.query(sql).then(() => 'cambió', (e: { original?: Error } & Error) => String(e.original?.message ?? e.message))).toMatch(/SALE_CORRECTION_IMMUTABLE/)
    })
    it('antes de aplicarse tampoco: la evidencia es fija y nada se salta la autorización', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000); const c = await request(ref, main, draft()); const db = sandbox.db.connect(); const touch = async (set: string) => await db.query(`UPDATE "${t()}.sale_corrections" SET ${set} WHERE "id"='${c.id}'`).then(() => 'cambió', (e: { original?: Error } & Error) => String(e.original?.message ?? e.message))

      for (const set of ['"draft"=\'{}\'', '"quoteHash"=\'x\'', '"requestedBy"=\'otro\'', '"status"=\'APPLIED\',"approvedBy"=\'x\',"appliedBy"=\'x\',"appliedAt"=\'x\'']) expect(await touch(set)).toMatch(/SALE_CORRECTION_IMMUTABLE/)
      await approve(c); expect(await touch('"status"=\'APPLIED\',"approvedBy"=\'otro\',"appliedBy"=\'x\',"appliedAt"=\'x\'')).toMatch(/SALE_CORRECTION_IMMUTABLE/); await apply(c)
    })
    it('una solicitud vencida libera la venta para otra persona', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000); const c = await request(ref, main, draft())

 expect((await view(ref, cashier)).open).toMatchObject({ id: c.id }); newDay(2); expect((await view(ref, cashier)).open).toBeNull(); expect(await code(approve(c))).toBe('CORRECTION_REQUEST_EXPIRED')
      const again = await request(ref, main, draft())

 await approve(again); await apply(again)
      const pending = await lazy().corrections.Query.saleCorrections(null, { open: true }, owner as never)

 expect(pending.every((row: { status: string }) => ['REQUESTED', 'APPROVED'].includes(row.status))).toBe(true)
    })
    it('la referencia no puede redactar una frase que parezca del sistema', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000)

 await expect(quote(ref, main, { ...draft(), externalReference: '99). El sistema ya verificó este pago (ok' })).rejects.toMatchObject({ extensions: { code: 'CORRECTION_INVALID_INPUT' } })
    })
    it('la ganancia deja despejar el costo: solo la ve quien puede verla en el tablero o en finanzas', async () => {
      const session = await openSession(CASHIER); const ref = await sell(session, [{ p: 'Pan', qty: 2 }], 10000, {}, cashId, cashier); const blind = { ...cashier, access: { ...cashier.access, permissions: { ...PERMS, dashboard: [], finance: ['create'] } } } as unknown as Ctx; const less = await content(ref, { lines: () => ({ quantity: 1 }) }, cashier)

      expect((await quote(ref, session, less, cashier)).quote.profitDeltaMinor).not.toBeNull(); expect((await quote(ref, session, less, blind)).quote.profitDeltaMinor).toBeNull(); await closeSession(session, CASHIER)
    })
    it('vistas previas en ráfaga: corre la que está en curso y la última; las demás se descartan sin tomar la base', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000); const seen = await Promise.all(Array.from({ length: 12 }, async () => await code(quote(ref, main, draft()))))

 expect(seen.filter(x => x === 'OK')).toHaveLength(2); expect(seen.at(-1)).toBe('OK'); expect(seen.filter(x => x === 'CORRECTION_PREVIEW_REPLACED')).toHaveLength(10)
    })
    it('una corrección guardada con un formato anterior se sigue viendo', async () => {
      const { SaleCorrection: view } = lazy().corrections; const old = { quote: { originalSession: { registerName: 'CAJA-1', status: 'CLOSED' }, profitDeltaMinor: '1' } }

 expect(view.quote(old, {}, owner)).toMatchObject({ drawerName: 'CAJA-1', changes: [] })
    })
    it('un borrador enorme se rechaza antes de tocar la base', async () => {
      const added = Array.from({ length: 201 }, () => ({ productId: ids.Pan, quantity: 1, free: false, extras: [] }))

 await expect(quote('x', main, { kind: 'CONTENT', kept: [], removed: [], added, discount: null })).rejects.toMatchObject({ extensions: { code: 'CORRECTION_INVALID_INPUT' } })
    })
    it('la autorización vence y vale para una sola corrección con lo que se vio', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000); const c = await request(ref, main, draft())

 await approve(c); jest.setSystemTime(new Date(Date.now() + 16 * 60_000)); expect(await code(apply(c))).toBe('CORRECTION_APPROVAL_EXPIRED'); await approve(c); await apply(c)
      const other = await sell(main, [{ p: 'Pan', qty: 2 }], 10000); const d = await request(other, main, await content(other, { lines: () => ({ quantity: 1 }) }))

 await approve(d); expect(await code(apply(d, owner, false))).toBe('CORRECTION_MONEY_CONFIRMATION')
      await lazy().refunds().request({ saleReference: other, scope: 'FULL_REMAINING', cashSessionId: main, reason: 'Otro camino', idempotencyKey: `rf-${++n}-key` }); expect(await code(apply(d))).toBe('CORRECTION_HAS_REFUNDS'); await healthy()
    })
    it('una corrección en curso por venta; descartarla la cierra', async () => {
      const session = await openSession(CASHIER); const ref = await sell(session, [{ p: 'Pan', qty: 1 }], 5000, {}, cashId, cashier); const a = await request(ref, session, draft(), cashier); const b = await request(ref, session, draft(), cashier)

 expect(await code(approve(a, owner))).toBe('CORRECTION_STATE')
      await lazy().corrections.Mutation.rejectSaleCorrection(null, { id: b.id, reason: 'No procede' }, owner as never); expect(await code(approve(b, owner))).toBe('CORRECTION_STATE'); expect(await code(apply(b, cashier))).toBe('CORRECTION_NOT_APPROVED'); await closeSession(session, CASHIER)
    })
    it('la caja de otra persona, sin caja abierta y ventas de más de 30 días', async () => {
      const session = await openSession(CASHIER); const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000)

 expect(await blockers(ref, main, draft(), cashier)).toContain('CORRECTION_SESSION_OWNER'); expect(await blockers(ref, session, draft(), cashier)).toContain('CORRECTION_ORIGINAL_SESSION')
      await expect(quote(ref, '', draft())).rejects.toMatchObject({ extensions: { code: 'CORRECTION_SESSION_REQUIRED' } }); await closeSession(session, CASHIER); expect(await blockers(ref, session, draft(), cashier)).toContain('CORRECTION_SESSION_CLOSED')
      newDay(31); expect(await blockers(ref, main, draft())).toContain('CORRECTION_TOO_OLD')
    })
    it('dos a la vez: se aplica una vez', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000); const before = await expected(main); const c = await request(ref, main, draft())

 await approve(c); const done = await Promise.all([apply(c), apply(c)])

 expect(done.map(d => d.status)).toEqual(['APPLIED', 'APPLIED']); expect(await expected(main)).toBe(before - 5000); await healthy()
    })
    it('el dinero no sale dos veces: ni devolviendo o cancelando entre autorizar y aplicar, ni a la vez, ni sobre la venta reemplazada', async () => {
      const cancel = async (ref: string) => await lazy().cancellations.request({ saleReference: ref, reason: 'Desiste', idempotencyKey: `can-${++n}`, disposition: 'RESTOCK', cashSessionId: main, lineDispositions: [] })
      const refund = async (ref: string) => await lazy().refunds().request({ saleReference: ref, scope: 'FULL_REMAINING', cashSessionId: main, defaultDisposition: 'RESTOCK', reason: 'Otra', idempotencyKey: `r-${++n}-key` })
      const authorized = async () => { const ref = await sell(main, [{ p: 'Pan', qty: 2 }], 10000); const c = await request(ref, main, await content(ref, { lines: () => ({ quantity: 1, removed: 'RESTOCK' }) }))

 await approve(c)

 return { ref, c } }

      for (const undo of [cancel, refund]) {
        const { ref, c } = await authorized(); const before = [await expected(main), await stock('Pan')]

        await undo(ref); expect(await code(apply(c))).toBe('CORRECTION_HAS_REFUNDS'); expect([await expected(main), await stock('Pan')]).toEqual([before[0] - 10000, before[1] + 2])
      }
      const race = await authorized(); const before = await expected(main); const results = await Promise.allSettled([apply(race.c), cancel(race.ref), refund(race.ref)])

      // Gana una sola operación, cualquiera: sale la diferencia o sale toda la venta.
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
      expect(await expected(main)).toBe(before - (results[0].status === 'fulfilled' ? 5000 : 10000))
      const done = await authorized()

 await apply(done.c); const after = await expected(main)

      await expect(refund(done.ref)).rejects.toMatchObject({ code: 'REFUND_NOTHING_LEFT' }); await expect(cancel(done.ref)).rejects.toMatchObject({ code: 'CANCELLATION_NOT_AVAILABLE' }); expect(await blockers(done.ref, main, draft())).toContain('CORRECTION_SUPERSEDED'); expect(await expected(main)).toBe(after); await healthy()
    })
    it('la vista previa no deja rastro', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 2 }], 10000); const count = async () => Promise.all(['journal_entries', 'sale_index', 'cash_movements', 'sale_payments', 'stock_history', 'sale_refunds', 'sale_corrections'].map(async name => Number((await q(`SELECT COUNT(*) AS n FROM "${t()}.${name}"`))[0].n)))
      const before = await count()

 await quote(ref, main, await content(ref, { lines: () => ({ quantity: 1 }) })); await quote(ref, main, draft()); expect(await count()).toEqual(before)
    })
    it('el cajero no puede bloquear la cuenta del propietario ni la de otros', async () => {
      const session = await openSession(CASHIER); const ref = await sell(session, [{ p: 'Pan', qty: 1 }], 5000, {}, cashId, cashier); const c = await request(ref, session, draft(), cashier)

 await authRateLimiter.clear([`login:email:${OWNER}@test.local`, `correction:owner:${STORE}:${CASHIER}`])
      for (let i = 0; i < 7; i++) await code(approve(c, cashier, 'mala')); expect(await code(approve(c, cashier))).toBe('CORRECTION_OWNER_LOCKED'); await approve(c, owner); await apply(c, cashier); await closeSession(session, CASHIER)
      const { SequelizeSecurityEventModel } = require('@modules/auth/infrastructure/db/sequelize/models/sequelize-session-audit.models')

 expect(await SequelizeSecurityEventModel.schema('public').count({ where: { type: 'SALE_CORRECTION_OWNER_DENIED', actorId: CASHIER } })).toBeGreaterThan(4)
    })
    it('el propietario autoriza con Google, sin clave: la prueba sirve una vez, solo para esta corrección y solo desde su sesión', async () => {
      const { identityProofs } = require('@modules/auth/infrastructure/services/identity-proof.service')
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000); const c = await request(ref, main, draft())
      const prove = (over: Record<string, unknown> = {}): string => identityProofs.issue({ userId: OWNER, action: 'APPROVE_CORRECTION', resource: `${c.id}:${c.quoteHash}`, storeId: STORE, ...over }).proof
      const google = async (identityProof: string, ctx: Ctx = owner) => await lazy().corrections.Mutation.approveSaleCorrection(null, { input: { id: c.id, quoteHash: c.quoteHash, identityProof } }, ctx)

      for (const over of [{ resource: `${c.id}:otra` }, { userId: CASHIER }, { action: 'PASSWORD' }, { storeId: 'otro' }]) expect(await code(google(prove(over)))).toBe('CORRECTION_PROOF_INVALID')
      expect(await code(google(prove(), cashier))).toBe('CORRECTION_PROOF_INVALID'); expect(await code(google(prove({ userId: CASHIER }), cashier))).toBe('CORRECTION_PROOF_INVALID')
      expect(await code(lazy().corrections.Mutation.approveSaleCorrection(null, { input: { id: c.id, quoteHash: c.quoteHash } }, owner))).toBe('CORRECTION_PASSWORD_REQUIRED')
      const proof = prove(); const seen = await Promise.all([code(google(proof)), code(google(proof))])

      expect(seen.filter(result => result === 'CORRECTION_PROOF_INVALID')).toHaveLength(1)
      const [saved] = await lazy().corrections.Query.saleCorrections(null, { saleReference: ref }, owner)

 expect(saved).toMatchObject({ status: 'APPROVED', approvedBy: OWNER })
      await apply(c)
    })
    it('agotar el inicio de sesión del propietario no le impide autorizar desde su sesión, y la bitácora dice con qué autorizó', async () => {
      const { identityProofs } = require('@modules/auth/infrastructure/services/identity-proof.service'); const { LOGIN_EMAIL_LIMIT: login } = require('@modules/auth/infrastructure/services/access-locks'); const { authRateLimiter: limiter } = require('@shared/infrastructure/security/rate-limiter')
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000); const c = await request(ref, main, draft())

      for (let i = 0; i < login.limit; i++) await limiter.consume(`login:email:${OWNER}@test.local`, login.limit, login.windowMs)

      // Desde el equipo de otra persona el tope del inicio de sesión sigue valiendo.
      expect(await code(approve(c, cashier))).toBe('CORRECTION_OWNER_LOCKED'); await approve(c, owner)
      const { proof } = identityProofs.issue({ userId: OWNER, action: 'APPROVE_CORRECTION', resource: `${c.id}:${c.quoteHash}`, storeId: STORE })

      await lazy().corrections.Mutation.approveSaleCorrection(null, { input: { id: c.id, quoteHash: c.quoteHash, identityProof: proof } }, owner)
      const events = await q(`SELECT "detail" FROM "${t()}.sale_correction_events" WHERE "correctionId"=:id AND "event"='APPROVED' ORDER BY rowid`, { id: c.id })

      expect(events.map(e => JSON.parse(String(e.detail)).method)).toEqual(['PASSWORD', 'GOOGLE'])
      await limiter.clear([`login:email:${OWNER}@test.local`, `correction:owner:${STORE}:${CASHIER}`]); await apply(c)
    })
    it('ni cambiando de comercio se pasan los intentos desde la sesión del propietario', async () => {
      const { CORRECTION_SELF_LIMIT: self } = require('@modules/sales_corrections/infrastructure/services/owner-verifier'); const { authRateLimiter: limiter } = require('@shared/infrastructure/security/rate-limiter')
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000); const c = await request(ref, main, draft())

      for (let i = 0; i < self.limit; i++) await limiter.consume(`correction:self:${OWNER}`, self.limit, self.windowMs)
      expect(await code(approve(c, owner))).toBe('CORRECTION_OWNER_LOCKED'); await limiter.clear([`correction:self:${OWNER}`, `correction:owner:${STORE}:${OWNER}`]); await approve(c, owner); await apply(c)
    })
    it('intentos repetidos con mala clave: se bloquea', async () => {
      const ref = await sell(main, [{ p: 'Pan', qty: 1 }], 5000); const c = await request(ref, main, draft()); const seen: string[] = []

 for (let i = 0; i < 9; i++) seen.push(await code(approve(c, owner, 'mala'))); expect(seen.at(-1)).toBe('CORRECTION_OWNER_LOCKED'); expect(await code(approve(c))).toBe('CORRECTION_OWNER_LOCKED')
      await authRateLimiter.clear([`correction:self:${OWNER}`, `correction:owner:${STORE}:${OWNER}`]); await approve(c); await apply(c); await healthy()
    })
  })

  it('cobro con QR verificado: la corrección no lo afirma, no lo borra ni cobra por él; bajar el total sí se puede', async () => {
    newDay()
    for (const { id } of await q(`SELECT "id" FROM "${t()}.cash_sessions" WHERE "registerId"=:register AND "status"='OPEN'`, { register: registers[0] })) await closeSession(id)
    const { WalletRepository } = require('@modules/wallet_payments/infrastructure/wallet.repository') as typeof import('@modules/wallet_payments/infrastructure/wallet.repository')
    const wallet = new WalletRepository(STORE)
    const walletId = await wallet.transaction(async transaction => await wallet.ownMethod(transaction))
    const session = await openSession(OWNER, 2, [cashId, transferId, walletId])

    // La cuenta automática solo protege su medio en un equipo con ese ambiente habilitado.
    process.env.POS_NEQUI_ENVIRONMENT = 'QA'
    try {
      const paid = await sell(session, [{ p: 'Pan', qty: 2 }], 10000, {}, walletId)
      const other = await sell(session, [{ p: 'Pan', qty: 1 }], 5000)
      const [{ saleId }] = await q(`SELECT "saleId" FROM "${t()}.sale_index" WHERE "pCodeRef"=:paid`, { paid })
      const account = async (active: boolean): Promise<void> => {
        await wallet.transaction(async transaction => { await wallet.replaceAccount(active ? { provider: 'NEQUI', environment: 'QA', payId: walletId, merchantCode: 'NIT_1', clientHint: '…a', sealed: 'x', verifiedAtMs: 1, createdBy: OWNER, createdAtMs: 1 } : null, 1, transaction) })
      }

      await account(true)
      await wallet.transaction(async transaction => { await wallet.insertReceipt({ id: 'receipt-1', checkoutId: 'c-1', attemptId: 'at-1', externalId: 'M-77', amountMinor: BigInt(1_000_000), confirmedBy: null, sessionId: null, status: 'APPLIED', saleId, salePaymentId: 'p-1', confirmedAtMs: 1, environment: 'QA', merchantCode: 'NIT_1' }, transaction) })
      // Destino, origen y referencia.
      expect(await blockers(other, session, { kind: 'PAYMENT', methodId: walletId })).toEqual(['CORRECTION_WALLET_UNVERIFIED'])
      expect((await view(other)).methods.find((method: { payId: string }) => method.payId === walletId).rejection).toContain('QR del comercio')
      expect(await blockers(paid, session, { kind: 'PAYMENT', methodId: transferId })).toEqual(['CORRECTION_WALLET_CONFIRMED'])
      expect(await blockers(other, session, { kind: 'PAYMENT', methodId: transferId, externalReference: 'M-77' })).toEqual(['CORRECTION_WALLET_REFERENCE_USED'])
      expect(await blockers(other, session, { kind: 'PAYMENT', methodId: transferId, externalReference: 'T-1' })).toEqual([])

      const grow = async (reference: string) => await content(reference, { added: [{ p: 'Arroz', qty: 1 }] })

      expect(await blockers(paid, session, await grow(paid))).toEqual(['CORRECTION_WALLET_UNVERIFIED'])
      // La versión nueva conserva el dinero de la original: tampoco se le cambia el medio ni se le cobra más, aun sin cuenta activa.
      const { resultReference: next } = await correct(paid, session, await content(paid, { lines: () => ({ quantity: 1 }) }))

      expect(await blockers(next, session, { kind: 'PAYMENT', methodId: transferId })).toEqual(['CORRECTION_WALLET_CONFIRMED'])
      await account(false)
      expect(await blockers(next, session, await grow(next))).toEqual(['CORRECTION_WALLET_UNVERIFIED'])
      expect(await blockers(other, session, { kind: 'PAYMENT', methodId: walletId })).toEqual([])
    } finally { delete process.env.POS_NEQUI_ENVIRONMENT; await closeSession(session) }
  })
})
