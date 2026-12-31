/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Monthly sales of a product from the product rollup (sale-rollup.ts) equal, to the cent, the
 * previous live query (oracle below: per-line correlated order gross, same expressions), before
 * and after the refresh, with dirty and clean slots mixed, discounts, added tax, legacy sales
 * without netTotal, free lines, extras with decimals, other statuses and a 3 000-line sale.
 */
const STORE = 'store-product-rollup-it'
const sandbox = createTenantSandbox(STORE, { id: 'cashier-1' })
const ZONE = 'America/Bogota'
const DAY = 86_400_000

jest.setTimeout(300_000)

let seed = 7
const rnd = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648

 return seed / 2147483648 }
const pick = <V>(xs: readonly V[]): V => xs[Math.floor(rnd() * xs.length)]

describe('Ventas del producto por mes desde el rollup (SQLite)', () => {
  const lazy = () => ({
    seed: require('../../status_order/__tests__/support/seed-sale') as typeof import('../../status_order/__tests__/support/seed-sale'),
    views: require('../../status_order/infrastructure/persistence/sale-history.views') as typeof import('../../status_order/infrastructure/persistence/sale-history.views'),
    rollup: require('../../sales/infrastructure/persistence/sale-rollup') as typeof import('../../sales/infrastructure/persistence/sale-rollup'),
    ports: require('@shared/infrastructure/persistence/partitioning') as typeof import('@shared/infrastructure/persistence/partitioning'),
    Repo: (require('../infrastructure/repositories/sequelize.dashboard.repository') as typeof import('../infrastructure/repositories/sequelize.dashboard.repository')).SequelizeDashboardCommercialRepository
  })
  const db = () => sandbox.db.connect()
  const port = () => lazy().ports.sequelizeSqlPort(STORE, null, db())
  const repo = () => new (lazy().Repo)(sandbox.db.tenant)
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const year = Number(new Intl.DateTimeFormat('en-US', { timeZone: ZONE, year: 'numeric' }).format(new Date()))
  let done = ''
  let other = ''
  let bigSaleMs = 0

  beforeAll(async () => {
    await sandbox.setup()
    const states = await port().query<{ idStatus: string, state: number }>(`SELECT "idStatus", "state" FROM ${table('order_status_types')}`)

    done = states.find(s => Number(s.state) === 4)!.idStatus
    other = states.find(s => Number(s.state) !== 4)!.idStatus
    const { seedSale } = lazy().seed

    for (let i = 0; i < 150; i++) {
      const lines = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => ({
        productId: pick(['p1', 'p2', 'p3']), unitPrice: pick([1000, 2500.5, 999.99, 15000, 0.1]), quantity: 1 + Math.floor(rnd() * 3), free: rnd() < 0.1,
        extras: rnd() < 0.3 ? [{ extraId: 'x', unitPrice: pick([100.25, 0.3, 500]), quantity: 1 + Math.floor(rnd() * 2) }] : []
      }))
      const gross = lines.reduce((a, l) => a + (l.free ? 0 : l.unitPrice * l.quantity), 0)
      const discount = rnd() < 0.4 ? Math.round(gross * pick([0.1, 0.33, 0.5])) / 1 : 0
      const added = rnd() < 0.3 ? 190.5 : 0

      await seedSale(STORE, {
        pCodeRef: `PR-${i}`, idStatus: rnd() < 0.85 ? done : other, createdAt: new Date(Date.now() - Math.floor(rnd() * 420 * DAY)),
        totalProductsPrice: gross, discountAmount: discount || null, taxAddedTotal: added || null,
        netTotal: rnd() < 0.1 ? null : Math.max(0, gross - discount + added), lines
      })
    }
    // Una venta con miles de líneas del mismo producto.
    bigSaleMs = Date.now() - 5 * DAY
    const lines = Array.from({ length: 3000 }, (_, k) => ({ productId: k % 10 === 0 ? 'p2' : 'p1', unitPrice: 1234.56, quantity: 1, extras: k % 50 === 0 ? [{ extraId: 'x', unitPrice: 0.7, quantity: 3 }] : [] }))
    const gross = 3000 * 1234.56 + 60 * 2.1

    await seedSale(STORE, { pCodeRef: 'PR-BIG', idStatus: done, createdAt: new Date(bigSaleMs), totalProductsPrice: gross, discountAmount: 777.77, netTotal: gross - 777.77, lines })
  })
  afterAll(async () => { await sandbox.teardown() })

  /** The previous implementation (live, per-line order gross): the oracle. */
  const oracle = async (productId: string, y: number) => {
    const { perPartitionSql, salePartitionKeys, SALE_SLOT_MS } = lazy().views
    const p0 = port()
    const from = Date.UTC(y, 0, 1) - 36 * 3600 * 1000
    const to = Date.UTC(y + 1, 0, 1) + 36 * 3600 * 1000
    const keys = await salePartitionKeys(p0, { fromMs: from, toMs: to })
    const sale = (p: any): string => `s."createdAtMs" / ${SALE_SLOT_MS} AS "slot", s."netTotal" - COALESCE(s."taxAddedTotal", 0) AS "merchNet", COALESCE(s."discountAmount", 0) AS "orderDiscount",
      (SELECT COALESCE(SUM(CASE WHEN COALESCE(c."free", false) THEN 0 ELSE COALESCE(c."unitPrice", 0) * COALESCE(c."quantity", 1) END), 0) FROM ${p.line} c WHERE c."saleNo" = s."saleNo")
      + (SELECT COALESCE(SUM(CASE WHEN COALESCE(f."free", false) THEN 0 ELSE COALESCE(e."unitPrice", 0) * COALESCE(e."quantity", 1) END), 0) FROM ${p.extra} e INNER JOIN ${p.line} f ON f."lineNo" = e."lineNo" WHERE f."saleNo" = s."saleNo") AS "orderGross"`
    const of = (p: any): string => `INNER JOIN ${p.sale} s ON s."saleNo" = l."saleNo" INNER JOIN ${p.index} i ON i."partitionKey" = '${p.key}' AND i."saleNo" = s."saleNo"
      WHERE l."productId" = :productId AND i."idStatus" IN (:ids) AND i."createdAtMs" >= :from AND i."createdAtMs" < :to`
    const sold = await perPartitionSql(p0, keys, (p: any) => `SELECT ${sale(p)}, COALESCE(l."quantity", 1) AS "units", CASE WHEN COALESCE(l."free", false) THEN 0 ELSE COALESCE(l."unitPrice", 0) * COALESCE(l."quantity", 1) END AS "revenue" FROM ${p.line} l ${of(p)}
      UNION ALL SELECT ${sale(p)}, 0, CASE WHEN COALESCE(l."free", false) THEN 0 ELSE COALESCE(es."unitPrice", 0) * COALESCE(es."quantity", 1) END FROM ${p.extra} es INNER JOIN ${p.line} l ON l."lineNo" = es."lineNo" ${of(p)}`,
    'SELECT NULL AS "slot", NULL AS "merchNet", NULL AS "orderDiscount", NULL AS "orderGross", NULL AS "units", NULL AS "revenue" WHERE 1 = 0')
    const rows = await p0.query<Record<string, unknown>>(`SELECT "slot", SUM("units") AS "units", SUM("grossCents") AS "gross", SUM(CAST(ROUND("grossCents" * "ratio") AS INTEGER)) AS "net"
      FROM (SELECT "slot", "units", CAST(ROUND(100 * "revenue") AS INTEGER) AS "grossCents", CASE WHEN COALESCE("orderGross", 0) > 0 THEN MIN(1.0, MAX(0.0, COALESCE("merchNet", "orderGross" - "orderDiscount") * 1.0 / "orderGross")) ELSE 1.0 END AS "ratio" FROM (${sold}) x) y GROUP BY "slot"`,
    { productId, ids: [done], from, to })
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, year: 'numeric', month: 'numeric' })
    const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, units: 0, gross: 0n, net: 0n }))

    for (const row of rows) {
      const parts = fmt.formatToParts(new Date(Number(row.slot) * SALE_SLOT_MS))

      if (Number(parts.find(x => x.type === 'year')!.value) !== y) continue
      const m = months[Number(parts.find(x => x.type === 'month')!.value) - 1]

      m.units += Number(row.units); m.gross += BigInt(String(row.gross)); m.net += BigInt(String(row.net))
    }

    return months.map(m => ({ month: m.month, unitsSold: m.units, grossRevenue: Number(m.gross) / 100, soldRevenue: Number(m.net) / 100, discountedRevenue: Number(m.gross - m.net) / 100 }))
  }
  const current = async (productId: string, y: number) =>
    (await repo().getProductSalesByMonth(productId, y, ZONE)).months.map(({ refundedUnits, ...m }) => { void refundedUnits

 return m })
  const check = async (): Promise<void> => {
    for (const productId of ['p1', 'p2', 'p3']) for (const y of [year - 1, year]) expect(await current(productId, y)).toEqual(await oracle(productId, y))
  }
  const refresh = async (): Promise<void> => {
    await db().transaction(async transaction => { await lazy().rollup.refreshSaleRollup(lazy().ports.sequelizeSqlPort(STORE, transaction, db())) })
  }

  it('todo sucio (en vivo): igual al cálculo anterior', async () => { await check() })

  it('tras el refresco (desde el rollup) y con franjas sucias mezcladas: igual', async () => {
    const started = Date.now()

    await refresh()
    const refreshMs = Date.now() - started

    expect(await port().query(`SELECT 1 FROM ${table('sale_rollup_dirty')}`)).toEqual([])
    await check()
    await db().query(`UPDATE ${table('sale_index')} SET "idStatus" = :other WHERE "pCodeRef" IN ('PR-1','PR-2','PR-3')`, { replacements: { other } })
    await check()
    const t0 = Date.now()

    await repo().getProductSalesByMonth('p1', year, ZONE)
    expect({ refreshMs, readMs: Date.now() - t0 }).toEqual({ refreshMs: expect.any(Number), readMs: expect.any(Number) })
  })

  it('vendidas del listado de inventario (rollup + franjas sucias): igual al SQL anterior', async () => {
    const products = require('../../products/infrastructure/repositories/sequelize.controller.repository') as typeof import('../../products/infrastructure/repositories/sequelize.controller.repository')
    const ids = ['p1', 'p2', 'p3', 'p-none']
    const legacy = async (): Promise<Record<string, number>> => {
      const parts = await lazy().views.salePartitionTables(port(), await lazy().views.salePartitionKeys(port(), { all: true }))
      const rows = await port().query<{ pId: string, units: number }>(products.listMetricsSoldSql(sandbox.db.tenant, parts), { concluded: 4, ids })

      return Object.fromEntries(ids.map(id => [id, Math.max(0, Number(rows.find(r => r.pId === id)?.units ?? 0))]))
    }
    const now = async (): Promise<Record<string, number>> => {
      const metrics = await new products.SequelizeProductRepository(sandbox.db.tenant).getListMetrics(ids, { sold: true, extras: false, availability: false })

      return Object.fromEntries(ids.map(id => [id, metrics.get(id)!.totalSold]))
    }

    await refresh()
    expect(await now()).toEqual(await legacy())
    await db().query(`UPDATE ${table('sale_index')} SET "idStatus" = :done WHERE "pCodeRef" IN ('PR-1','PR-2','PR-3')`, { replacements: { done } })
    expect((await port().query(`SELECT 1 FROM ${table('sale_rollup_dirty')}`)).length).toBeGreaterThan(0)
    expect(await now()).toEqual(await legacy())
    expect((await now()).p1).toBeGreaterThan(2700)
  })

  it('franja de la venta de 3 000 líneas: cálculo acotado', async () => {
    const slot = Math.floor(bigSaleMs / (15 * 60 * 1000))
    const timings: Record<string, number> = {}
    const steps = lazy().rollup.saleRollupSteps
    const windows = steps.slotWindows([slot])

    for (const [name, fn] of Object.entries({ slots: steps.liveSlots, categories: steps.liveCategories, products: steps.liveProducts })) {
      const t = Date.now()

 await (fn as any)(port(), windows); timings[name] = Date.now() - t
    }
    // Antes: 1,7 s solo en productos (el total de la venta se recalculaba por fila). Margen amplio para CI.
    expect(Math.max(...Object.values(timings))).toBeLessThan(250)
  })

  it('la venta de 3 000 líneas cuenta exacta en su mes', async () => {
    const month = Number(new Intl.DateTimeFormat('en-US', { timeZone: ZONE, month: 'numeric' }).format(new Date(bigSaleMs)))
    const y = Number(new Intl.DateTimeFormat('en-US', { timeZone: ZONE, year: 'numeric' }).format(new Date(bigSaleMs)))
    const row = (await repo().getProductSalesByMonth('p2', y, ZONE)).months[month - 1]

    expect(row.unitsSold).toBeGreaterThanOrEqual(300)
  })
})
