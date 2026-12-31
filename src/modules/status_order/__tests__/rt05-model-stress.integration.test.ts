/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * RT-05 modelo de estados independiente + stress sobre el camino REAL (resolver registerSalesStore con caja,
 * TableSessionService, PendingSalesService, refunds, cash.move) en SQLite.
 * El oráculo NO usa el motor: precios con IVA incluido exactos (11.900 → 1.900 IVA; 10.800 INC8 → 800; excluido → 0),
 * stock / reservado / caja / nº de ventas / Σ impuesto se llevan a mano y se comparan tras CADA transición.
 * Variables: RT05_SEQS (500), RT05_STEPS (8), RT05_STRESS (1000), RT05_SEED (20261201).
 */
const STORE = 'rt05-model-it'
const STORE_B = 'rt05-model-it-b'
const cashiers = [{ id: 'cashier-1', storeId: STORE }, { id: 'cashier-2', storeId: STORE }]
const sandbox = createTenantSandbox(STORE, cashiers[0])
const profile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, defaultTaxCode: null, pricesIncludeTax: true, deliveryTaxable: true }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))
jest.setTimeout(3_600_000)

const SEQS = Number(process.env.RT05_SEQS ?? 500)
const STEPS = Number(process.env.RT05_STEPS ?? 8)
const STRESS = Number(process.env.RT05_STRESS ?? 1000)
const SEED = Number(process.env.RT05_SEED ?? 20261201)
const TABLES = ['b1111111-1111-4111-8111-111111111111', 'b2222222-2222-4222-8222-222222222222', 'b3333333-3333-4333-8333-333333333333']

function rng (seed: number) {
  let a = seed >>> 0

  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a

 t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61)

 return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

type Prod = { pId: string; price: number; tax: 'IVA_19' | 'INC_8' | 'IVA_EXCLUIDO'; managed: boolean }
const taxPerUnit = (p: Prod, discount: boolean) => {
  const unit = discount ? p.price * 0.5 : p.price

  return p.tax === 'IVA_19' ? unit - unit / 1.19 : p.tax === 'INC_8' ? unit - unit / 1.08 : 0
}

describe('RT-05 modelo de estados + stress — SQLite', () => {
  const t = () => sandbox.db.tenant
  const db = () => sandbox.db.connect()
  const q = async <T = any>(s: string, r: Record<string, unknown> = {}) => await db().query(s, { type: 'SELECT', replacements: r }) as T[]
  const orders = () => require('../interfaces/graphql/resolvers/order.resolver').orderResolvers
  const cashOf = (c: { id: string; storeId: string }) => require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(c)
  // D-12: los cajeros del stress aplican descuentos del 50 %: rol con orders.approve (sin read_all: alcance OWN como antes).
  const ctxOf = (c: { id: string; storeId: string }) => ({ restaurant: c.storeId, User: { id: c.id, restaurant: { idStore: c.storeId } }, access: { idStore: c.storeId, isOwner: false, permissions: { orders: ['create', 'approve'] } }, pubsub: { publish: async () => undefined } })
  const tableSvc = (store: string) => new (require('../../tables/application/table-sessions.service').TableSessionService)(store,
    new (require('../../tables/infrastructure/repositories/sequelize-table-session.repository').SequelizeTableSessionRepository)(store),
    new (require('../../tables/infrastructure/catalog/sequelize-session-catalog').SequelizeSessionCatalog)(store), { publish: () => undefined })
  const refunds = (c: { id: string; storeId: string }) => require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(c).refunds
  const products: Prod[] = [
    { pId: 'm-iva', price: 11900, tax: 'IVA_19', managed: true },
    { pId: 'm-inc', price: 10800, tax: 'INC_8', managed: true },
    { pId: 'm-free', price: 11900, tax: 'IVA_19', managed: false }
  ]
  const session: Record<string, string> = {}
  const cashMethod: Record<string, string> = {}
  const setupStore = async (store: string, ops: Array<{ id: string; storeId: string }>) => {
    const tenant = require('@shared/utils/tenant.utils').getTenantName(store)

    for (const p of products) {
      await sandbox.db.models.Product.schema(tenant).create({ pId: p.pId, idStore: store, pName: p.pId, pCode: p.pId, pState: 1, sTateLogistic: 1, ProPrice: p.price, stock: p.managed ? 100000 : 0, manageStock: p.managed, taxCode: p.tax, priceIncludesTax: true } as never)
      if (p.managed) await sandbox.db.models.StockHistory.schema(tenant).create({ pId: p.pId, delta: 100000, type: 'RESTOCK', meta: '{}', createdAt: new Date(), updatedAt: new Date() })
    }
    const now = new Date().toISOString()

    for (const [i, tableId] of TABLES.entries()) {
      await db().query(`INSERT INTO "${tenant}.store_tables" ("tableId","tableName","seats","section","tableState","createdAt","updatedAt") VALUES (:tableId,:n,4,'S',1,:now,:now)`, { replacements: { tableId, n: `Mesa ${i + 1}`, now } })
    }
    for (const [i, c] of ops.entries()) {
      const cash = cashOf(c)
      const register = await cash.operations.saveRegister({ code: `CAJA-${i}`, name: `Caja ${i}`, defaultFloat: '100000.00', minimumFloat: '50000.00', closingTolerance: '0.00', blindCountRequired: false, active: true })

      cashMethod[store] = (await cash.financialMethodReader.findAll(store)).find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
      session[c.id + store] = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: `open-${c.id}`, selectedPaymentMethodIds: [cashMethod[store]] })).id
    }
  }
  let refSeq = 0
  const sell = async (c: { id: string; storeId: string }, lines: Array<{ p: Prod; qty: number }>, opts: { discount?: boolean; tip?: number; ref?: string; table?: { tableId: string; sessionId: string } } = {}) => {
    const ref = opts.ref ?? `M-${c.storeId.slice(-1)}-${++refSeq}`
    const gross = lines.reduce((s, l) => s + l.p.price * l.qty, 0)
    const net = opts.discount ? gross * 0.5 : gross
    const amount = (net + (opts.tip ?? 0)).toFixed(2)
    const res = await orders().Mutation.registerSalesStore(null, {
      input: lines.map((l, i) => ({ pId: l.p.pId, shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}-${i}`, cantProducts: l.qty, comments: '', dataExtra: [], dataOptional: [] })),
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: cashMethod[c.storeId], cashSessionId: session[c.id + c.storeId],
      change: 0, tip: opts.tip ?? 0, valueDelivery: 0, totalProductsPrice: net,
      ...(opts.discount ? { discount: { type: 'PERCENT', value: 50 } } : {}),
      ...(opts.table ? { tableId: opts.table.tableId, tableSessionId: opts.table.sessionId } : {}),
      paymentInput: { methodId: cashMethod[c.storeId], amountApplied: amount, cashTendered: amount, expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
    }, ctxOf(c))

    return { res, ref, amountMinor: BigInt(Math.round(Number(amount) * 100)), tax: lines.reduce((s, l) => s + taxPerUnit(l.p, Boolean(opts.discount)) * l.qty, 0) }
  }
  /** Estado real leído por SQL (independiente del código bajo prueba). */
  const actual = async (store: string, ops: Array<{ id: string; storeId: string }>) => {
    const tenant = require('@shared/utils/tenant.utils').getTenantName(store)
    const out: Record<string, unknown> = {}

    for (const p of products.filter(x => x.managed)) {
      const [r] = await q(`SELECT (SELECT "stock" FROM "${tenant}.product_models" WHERE "pId"=:p) AS s,
        (SELECT COALESCE(SUM("delta"),0) FROM "${tenant}.stock_history" WHERE "pId"=:p) AS k,
        (SELECT COALESCE(SUM("quantity"-"consumedQty"-"releasedQty"),0) FROM "${tenant}.inventory_reservations" WHERE "unitId"=:p AND "status"='ACTIVE') AS r`, { p: p.pId })

      out[`stock:${p.pId}`] = Number(r.s); out[`kardex:${p.pId}`] = Number(r.k); out[`reserved:${p.pId}`] = Number(r.r)
    }
    for (const c of ops) out[`cash:${c.id}`] = String((await cashOf(c).operations.getSession(session[c.id + store])).expectedBalanceMinor)
    const [o] = await q(`SELECT COUNT(*) AS n, COUNT(DISTINCT "pCodeRef") AS d, COALESCE(SUM("taxIncludedTotal"),0) AS tax FROM ${(await (require('../infrastructure/persistence/sale-history.views') as typeof import('../infrastructure/persistence/sale-history.views')).saleViewsForTenant(tenant)).orders} o`)
    const [p] = await q(`SELECT COUNT(*) AS n FROM "${tenant}.sale_payments" WHERE "direction"='COLLECTION' AND "status"='CONFIRMED'`)

    out.orders = Number(o.n); out.distinctRefs = Number(o.d); out.collections = Number(p.n); out.taxCents = Math.round(Number(o.tax) * 100)

    return out
  }

  beforeAll(async () => {
    await sandbox.setup()
    await setupStore(STORE, cashiers)
    // Segundo tenant en el mismo archivo SQLite.
    await sandbox.db.models.User.schema('public').create({ id: 'owner-b', email: 'b@test.local', name: 'b' })
    await sandbox.db.models.Store.schema('public').create({ idStore: STORE_B, id: 'owner-b', storeName: 'B', deliveryTimeMinutes: 30, emailStore: 'b@t.local', storePhone: '3000000002' })
    await (await require('@shared/infrastructure/db/sequelize/migrations/umzug.config').createUmzugMigrator(require('@shared/utils/tenant.utils').getTenantName(STORE_B))).up()
    await setupStore(STORE_B, [{ id: 'cashier-b', storeId: STORE_B }])
  })
  afterAll(() => sandbox.teardown())

  it(`modelo de estados: ${SEQS} secuencias × ${STEPS} pasos (semilla ${SEED}) sin divergencias`, async () => {
    const started = Date.now()
    const ops = cashiers
    const model: Record<string, any> = await actual(STORE, ops)
    const openTabs: Array<{ tableId: string; sessionId: string; p: Prod; qty: number; stale: boolean; taxAtAdd: string; c: { id: string; storeId: string } }> = []
    const refundable: Array<{ ref: string; p: Prod; c: typeof cashiers[0] }> = []
    const pendings: Array<{ id: string; p: Prod; qty: number }> = []
    const divergences: Array<{ seq: number; step: number; op: string; diff: Record<string, [unknown, unknown]> }> = []
    const counts: Record<string, number> = {}
    let lastSale: { c: typeof cashiers[0]; lines: Array<{ p: Prod; qty: number }>; ref: string; discount: boolean; tip: number } | null = null
    const avail = (p: Prod) => model[`stock:${p.pId}`] - model[`reserved:${p.pId}`]
    const addCash = (c: typeof cashiers[0], minor: bigint) => { model[`cash:${c.id}`] = String(BigInt(model[`cash:${c.id}`]) + minor) }
    let pendSeq = 0

    for (let seq = 0; seq < SEQS; seq++) {
      const r = rng(SEED + seq)
      const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)]

      for (let step = 0; step < STEPS; step++) {
        const c = pick(cashiers)
        const roll = r()
        let op = ''

        if (roll < 0.34) {
          op = 'venta'
          const p = pick(products); const qty = 1 + Math.floor(r() * 3); const discount = r() < 0.3; const tip = r() < 0.2 ? 1000 : 0
          const s = await sell(c, [{ p, qty }], { discount, tip })
          const can = !p.managed || qty <= avail(p)

          if (can) {
            if (p.managed) { model[`stock:${p.pId}`] -= qty; model[`kardex:${p.pId}`] -= qty }
            addCash(c, s.amountMinor); model.orders++; model.distinctRefs++; model.collections++; model.taxCents += Math.round(s.tax * 100)
            if (!discount && !tip) refundable.push({ ref: s.ref, p, c })
            lastSale = { c, lines: [{ p, qty }], ref: s.ref, discount, tip }
          }
          if (s.res.success !== can) op += `!success=${s.res.success}:${s.res.message}`
        } else if (roll < 0.40 && lastSale) {
          op = 'reintento'
          const s = await sell(lastSale.c, lastSale.lines, { ref: lastSale.ref, discount: lastSale.discount, tip: lastSale.tip })

          if (!s.res.success) op += `!fallo:${s.res.message}`
        } else if (roll < 0.52) {
          op = 'reservar'
          const free = TABLES.filter(tb => !openTabs.some(o => o.tableId === tb))

          if (free.length === 0) { op = 'reservar(sin mesa)'; continue }
          const p = pick(products.filter(x => x.managed)); const qty = 1 + Math.floor(r() * 3)
          const { session: s } = await tableSvc(STORE).open({ tableId: free[0] }, c)
          let ok = true

          try { await tableSvc(STORE).addItems({ sessionId: s.sessionId, items: [{ pId: p.pId, quantity: qty }] }, c) } catch { ok = false }
          if (ok !== qty <= avail(p)) op += `!reserve ok=${ok}`
          if (ok) model[`reserved:${p.pId}`] += qty
          openTabs.push({ tableId: free[0], sessionId: s.sessionId, p, qty: ok ? qty : 0, stale: false, taxAtAdd: p.tax, c })
        } else if (roll < 0.58 && openTabs.length) {
          op = 'liberar(cancelar mesa)'
          const tab = openTabs.splice(Math.floor(r() * openTabs.length), 1)[0]

          await tableSvc(STORE).cancel({ sessionId: tab.sessionId, reason: 'modelo' }, c, { canApprove: true })
          model[`reserved:${tab.p.pId}`] -= tab.qty
        } else if (roll < 0.68 && openTabs.some(o => o.qty > 0)) {
          op = 'cobrar mesa'
          const i = openTabs.findIndex(o => o.qty > 0); const tab = openTabs[i]

          tab.stale = tab.p.tax !== tab.taxAtAdd
          let s = await sell(tab.c, [{ p: tab.p, qty: tab.qty }], { table: tab })

          if (tab.stale && s.res.success) op += `!cobró con impuesto viejo (tax=${tab.p.tax})`
          if (tab.stale && !s.res.success) {
            await tableSvc(STORE).reprice({ sessionId: tab.sessionId }, tab.c)
            s = await sell(tab.c, [{ p: tab.p, qty: tab.qty }], { table: tab })
            tab.taxAtAdd = tab.p.tax
          }
          if (s.res.success) {
            openTabs.splice(i, 1)
            model[`reserved:${tab.p.pId}`] -= tab.qty; model[`stock:${tab.p.pId}`] -= tab.qty; model[`kardex:${tab.p.pId}`] -= tab.qty
            addCash(tab.c, s.amountMinor); model.orders++; model.distinctRefs++; model.collections++; model.taxCents += Math.round(s.tax * 100)
          } else op += `!${s.res.message}`
        } else if (roll < 0.74) {
          op = 'pendiente+cancelar'
          const p = pick(products.filter(x => x.managed)); const qty = 1 + Math.floor(r() * 2)
          const id = `order_model_${String(++pendSeq).padStart(6, '0')}`
          const P = require('../../pending_sales/main/factories/pending-sales.factory').PendingSalesFactory(STORE)
          let ok = true

          try { await P.save({ id, ticket: `ESP-${pendSeq}`, itemCount: 1, total: String(p.price * qty), snapshot: JSON.stringify({ products: [{ pId: p.pId, pName: 'x', ProQuantity: qty, ProPrice: p.price }], values: {} }) }, c.id) } catch { ok = false }
          if (ok !== qty <= avail(p)) op += `!pending ok=${ok}`
          if (ok) { pendings.push({ id, p, qty }); model[`reserved:${p.pId}`] += qty }
          if (ok && r() < 0.6) { await P.setStatus(id, 'CANCELLED', c.id); pendings.pop(); model[`reserved:${p.pId}`] -= qty }
        } else if (roll < 0.82 && refundable.length) {
          op = 'devolver'
          const sale = refundable.splice(Math.floor(r() * refundable.length), 1)[0]
          const line = (await refunds(sale.c).preview(sale.ref)).lines[0]
          const refund = await refunds(sale.c).request({ saleReference: sale.ref, scope: 'SELECTED', cashSessionId: session[sale.c.id + STORE],
            items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: sale.p.managed ? 'RESTOCK' : 'NO_STOCK' }], reason: 'modelo', idempotencyKey: `rf-${sale.ref}` })

          if (refund.status !== 'COMPLETED') op += `!${refund.status}`
          else {
            addCash(sale.c, -BigInt(sale.p.price * 100))
            if (sale.p.managed) { model[`stock:${sale.p.pId}`] += 1; model[`kardex:${sale.p.pId}`] += 1 }
          }
        } else if (roll < 0.90) {
          op = 'movimiento de caja'
          const amount = (1000 + Math.floor(r() * 50) * 100)

          await cashOf(c).operations.move({ sessionId: session[c.id + STORE], type: 'MANUAL_IN', amount: amount.toFixed(2), reason: 'modelo', idempotencyKey: `mv-${seq}-${step}` })
          addCash(c, BigInt(amount * 100))
        } else if (roll < 0.95) {
          op = 'cambiar config fiscal'
          const p = products[0]

          p.tax = p.tax === 'IVA_19' ? 'IVA_EXCLUIDO' : 'IVA_19'
          await db().query(`UPDATE "${t()}.product_models" SET "taxCode"=:c WHERE "pId"=:p`, { replacements: { c: p.tax, p: p.pId } })
          for (const o of openTabs) if (o.p.pId === p.pId && o.qty > 0) o.stale = true
        } else {
          op = 'consultar'
          const recon = await require('../../stock/interfaces/graphql/resolvers/inventory-availability.resolver').inventoryAvailabilityResolvers.Query.stockReconciliation(undefined, {}, ctxOf(c))

          if (recon.length) op += `!recon=${recon.length}`
        }
        counts[op.split('!')[0]] = (counts[op.split('!')[0]] ?? 0) + 1
        const real = await actual(STORE, ops)
        const diff: Record<string, [unknown, unknown]> = {}

        for (const k of Object.keys(real)) if (String(real[k]) !== String(model[k])) diff[k] = [model[k], real[k]]
        if (op.includes('!') || Object.keys(diff).length) {
          divergences.push({ seq, step, op, diff })
          Object.assign(model, real) // re-sincroniza para seguir buscando divergencias independientes
        }
      }
    }
    // Cierra pendientes / mesas para que el siguiente test parta limpio.
    for (const o of openTabs) await tableSvc(STORE).cancel({ sessionId: o.sessionId, reason: 'fin' }, cashiers[0], { canApprove: true })
    for (const p of pendings) await require('../../pending_sales/main/factories/pending-sales.factory').PendingSalesFactory(STORE).setStatus(p.id, 'CANCELLED', 'cashier-1')
    console.log(`RT05MODEL ${JSON.stringify({ seqs: SEQS, steps: STEPS, ms: Date.now() - started, counts, divergences: divergences.length, first: divergences.slice(0, 5) })}`)
    expect(divergences).toEqual([])
  })

  it(`stress: ${STRESS} ventas reales en 2 tenants / 3 cajeros, con descuentos, propinas, devoluciones, cancelaciones y conciliación periódica`, async () => {
    const started = Date.now(); const mem0 = process.memoryUsage().heapUsed
    const ops = [...cashiers, { id: 'cashier-b', storeId: STORE_B }]
    const before: Record<string, any> = { [STORE]: await actual(STORE, cashiers), [STORE_B]: await actual(STORE_B, [ops[2]]) }
    const r = rng(SEED * 7)
    let ok = 0; let failed = 0; let refundsDone = 0; let dupRetries = 0; let cancels = 0; const errors: Record<string, number> = {}
    const expectCash: Record<string, bigint> = {}
    const expectStock: Record<string, number> = {}
    let peak = 0
    const recon: Array<{ at: number; issues: unknown }> = []
    const BATCH = 10

    for (let i = 0; i < STRESS; i += BATCH) {
      const jobs = Array.from({ length: Math.min(BATCH, STRESS - i) }, async () => {
        const c = ops[Math.floor(r() * ops.length)]
        const p = products[Math.floor(r() * 2)]
        const qty = 1 + Math.floor(r() * 2)
        const discount = r() < 0.25; const tip = r() < 0.15 ? 500 : 0
        const s = await sell(c, [{ p, qty }], { discount, tip })

        if (!s.res.success) { failed++; errors[s.res.message] = (errors[s.res.message] ?? 0) + 1

 return }
        ok++
        expectCash[c.id] = (expectCash[c.id] ?? 0n) + s.amountMinor
        expectStock[`${c.storeId}:${p.pId}`] = (expectStock[`${c.storeId}:${p.pId}`] ?? 0) - qty
        const roll = r()

        if (roll < 0.03) { dupRetries++; const again = await sell(c, [{ p, qty }], { discount, tip, ref: s.ref })

 if (!again.res.success) errors.dupRetryFailed = (errors.dupRetryFailed ?? 0) + 1 }
        if (roll > 0.95 && !discount && !tip) {
          const line = (await refunds(c).preview(s.ref)).lines[0]
          const rf = await refunds(c).request({ saleReference: s.ref, scope: 'SELECTED', cashSessionId: session[c.id + c.storeId], items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }], reason: 'stress', idempotencyKey: `rs-${s.ref}` })

          if (rf.status === 'COMPLETED') { refundsDone++; expectCash[c.id] -= BigInt(p.price * 100); expectStock[`${c.storeId}:${p.pId}`] += 1 }
        }
      })

      if (r() < 0.05) {
        jobs.push((async () => {
          const P = require('../../pending_sales/main/factories/pending-sales.factory').PendingSalesFactory(STORE)
          const id = `order_stress_${String(i).padStart(6, '0')}`

          await P.save({ id, ticket: `EST-${i}`, itemCount: 1, total: '10800', snapshot: JSON.stringify({ products: [{ pId: 'm-inc', pName: 'x', ProQuantity: 1, ProPrice: 10800 }], values: {} }) }, 'cashier-1')
          await P.setStatus(id, 'CANCELLED', 'cashier-1'); cancels++
        })())
      }
      await Promise.all(jobs)
      peak = Math.max(peak, process.memoryUsage().heapUsed)
      if ((i + BATCH) % 200 === 0 || i + BATCH >= STRESS) {
        const issues: Record<string, unknown> = {}

        for (const store of [STORE, STORE_B]) {
          const ctx = ctxOf({ id: 'x', storeId: store })
          const rec = await require('../../stock/interfaces/graphql/resolvers/inventory-availability.resolver').inventoryAvailabilityResolvers.Query.stockReconciliation(undefined, {}, ctx)
          const a = await actual(store, ops.filter(o => o.storeId === store))

          if (rec.length) issues[`recon:${store}`] = rec
          // Contadores transaccionales de ventas (sale-totals.ts): exactos frente a las filas y las cabeceras.
          const sqlPort = require('@shared/infrastructure/persistence/partitioning').sequelizeSqlPort(store, undefined, db())
          const totalsDiff = await require('../../sales/infrastructure/persistence/sale-totals').compareSaleTotals(sqlPort)

          if (totalsDiff.length) issues[`totals:${store}`] = totalsDiff
          const amountsDiff = await require('../infrastructure/persistence/sale-index-amounts').compareSaleIndexAmounts(sqlPort)

          if (amountsDiff.length) issues[`indexAmounts:${store}`] = amountsDiff
          if (a.orders !== a.distinctRefs) issues[`dupRefs:${store}`] = [a.orders, a.distinctRefs]
          for (const p of products.filter(x => x.managed)) {
            const exp = before[store][`stock:${p.pId}`] + (expectStock[`${store}:${p.pId}`] ?? 0)

            if (a[`stock:${p.pId}`] !== exp) issues[`stock:${store}:${p.pId}`] = [exp, a[`stock:${p.pId}`]]
            if (a[`reserved:${p.pId}`] !== 0) issues[`reserved:${store}:${p.pId}`] = a[`reserved:${p.pId}`]
          }
          for (const c of ops.filter(o => o.storeId === store)) {
            const exp = BigInt(before[store][`cash:${c.id}`]) + (expectCash[c.id] ?? 0n)

            if (String(a[`cash:${c.id}`]) !== String(exp)) issues[`cash:${c.id}`] = [String(exp), a[`cash:${c.id}`]]
          }
        }
        recon.push({ at: i + BATCH, issues })
      }
    }
    const ms = Date.now() - started
    const metrics = { sales: STRESS, ok, failed, errors, refundsDone, dupRetries, cancels, ms, perSaleMs: +(ms / STRESS).toFixed(1),
      heapStartMB: +(mem0 / 1e6).toFixed(1), heapPeakMB: +(peak / 1e6).toFixed(1), rssMB: +(process.memoryUsage().rss / 1e6).toFixed(1),
      reconciliations: recon.length, reconIssues: recon.filter(x => Object.keys(x.issues as object).length).slice(0, 3) }

    console.log(`RT05STRESS ${JSON.stringify(metrics)}`)
    expect({ failed, reconIssues: metrics.reconIssues }).toEqual({ failed: 0, reconIssues: [] })
  })

  it('venta de 3 000 líneas por el camino real: registro, lectura, devolución y agregados en tiempo acotado', async () => {
    const c = cashiers[0]
    const LINES = 3000
    const timing: Record<string, number> = {}
    const time = async (name: string, fn: () => Promise<any>): Promise<any> => { const t = Date.now(); const v = await fn()

 timing[name] = Date.now() - t

 return v }
    const lines = Array.from({ length: LINES }, (_, i) => ({ p: products[i % 3], qty: 1 }))
    const s = await time('register', () => sell(c, lines))

    expect(s.res.success).toBe(true)
    const detail = await time('getOneSalesStore', () => orders().Query.getOneSalesStore(null, { pCodeRef: s.ref }, ctxOf(c)))

    expect(detail).toBeTruthy()
    const preview = await time('refundPreview', () => refunds(c).preview(s.ref))

    expect(preview.lines.length).toBeGreaterThanOrEqual(LINES)
    const line = preview.lines.find((l: unknown) => JSON.stringify(l).includes('m-iva'))
    const rf = await time('refundOneLine', () => refunds(c).request({ saleReference: s.ref, scope: 'SELECTED', cashSessionId: session[c.id + c.storeId], items: [{ shoppingCartId: line.shoppingCartId, quantity: 1, disposition: 'RESTOCK' }], reason: 'prueba', idempotencyKey: `rf-big-${s.ref}` }))

    expect(rf.status).toBe('COMPLETED')
    const store = c.storeId
    const rollup = require('../../sales/infrastructure/persistence/sale-rollup')

    await time('rollupSync', () => rollup.syncSaleRollup(db(), store))
    const totals = require('../../sales/infrastructure/persistence/sale-totals')
    const port = require('@shared/infrastructure/persistence/partitioning').sequelizeSqlPort(store, undefined, db())

    expect(await totals.compareSaleTotals(port)).toEqual([])
    const dash = new (require('../../dashboard_commercial/infrastructure/repositories/sequelize.dashboard.repository').SequelizeDashboardCommercialRepository)(t())
    const year = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Bogota', year: 'numeric' }).format(new Date()))

    await time('productSalesByMonth', () => dash.getProductSalesByMonth('m-iva', year, 'America/Bogota'))
    console.log(`BIG_SALE ${JSON.stringify(timing)}`)
  })

  it('sonda: venta tras alternar el impuesto del producto (IVA_19 ↔ IVA_EXCLUIDO) en caliente', async () => {
    const out: Array<[string, boolean, string]> = []

    for (const code of ['IVA_EXCLUIDO', 'IVA_19', 'IVA_EXCLUIDO']) {
      products[0].tax = code as Prod['tax']
      await db().query(`UPDATE "${t()}.product_models" SET "taxCode"=:c WHERE "pId"='m-iva'`, { replacements: { c: code } })
      for (const c of cashiers) { const s = await sell(c, [{ p: products[0], qty: 1 }])

 out.push([code, s.res.success, s.res.message]) }
    }
    console.log(`RT05TAXPROBE ${JSON.stringify(out)}`)
    expect(out.every(o => o[1])).toBe(true)
  })
})
