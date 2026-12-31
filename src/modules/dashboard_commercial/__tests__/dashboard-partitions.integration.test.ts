/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Dashboard over the light sale history split in partitions (ADR-P10, quarterly since 2026-12-08):
 * real tenant on SQLite, sales in two partitions (ALL for the one before the policy's start and the
 * current quarter's), a refund confirmed in the period of a sale of the other partition. Every query
 * reads each partition over its physical tables; totals must not depend on how sales are split.
 */
const STORE = 'store-dashboard-partitions-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(120_000)

const DAY = 86_400_000
const now = Date.now()
const AT = { a: new Date(now - 100 * DAY), b: new Date(now - 3_600_000), gift: new Date(now - 2 * DAY), open: new Date(now - 7_200_000), old: new Date(now - 400 * DAY) }
const REFUND_AT = new Date(now - 1_800_000)
const ZONE = 'America/Bogota'
const filter = (extra: Record<string, unknown> = {}) => ({
  preset: 'custom', timezone: ZONE, startAt: new Date(AT.a.getTime() - DAY).toISOString(), endAt: new Date(now + DAY).toISOString(), ...extra
})
const monthIn = (date: Date): { year: number, month: number } => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, year: 'numeric', month: 'numeric' }).formatToParts(date)

  return { year: Number(parts.find(p => p.type === 'year')?.value), month: Number(parts.find(p => p.type === 'month')?.value) }
}

describe('Dashboard con el historial de ventas por partición (SQLite)', () => {
  const lazy = () => ({
    seed: require('../../status_order/__tests__/support/seed-sale') as typeof import('../../status_order/__tests__/support/seed-sale'),
    Repo: (require('../infrastructure/repositories/sequelize.dashboard.repository') as typeof import('../infrastructure/repositories/sequelize.dashboard.repository')).SequelizeDashboardCommercialRepository
  })
  const db = () => sandbox.db.connect()
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const repo = () => new (lazy().Repo)(sandbox.db.tenant)

  beforeAll(async () => {
    await sandbox.setup()
    const { seedSale } = lazy().seed
    const [done] = await db().query(`SELECT "idStatus" FROM ${table('order_status_types')} WHERE "state" = 4 LIMIT 1`, { type: 'SELECT' as never }) as Array<{ idStatus: string }>
    const [open] = await db().query(`SELECT "idStatus" FROM ${table('order_status_types')} WHERE "state" <> 4 LIMIT 1`, { type: 'SELECT' as never }) as Array<{ idStatus: string }>
    const pizza = (quantity: number, extras: Array<{ extraId: string, unitPrice: number }> = []) =>
      ({ productId: 'prod-pizza', name: 'Pizza', unitPrice: 10000, quantity, extras })
    // A: gross 26.000 (pizza ×2 + queso 1.000 + gaseosa 5.000), 10 % de descuento → neto 23.400.
    const a = await seedSale(STORE, {
      pCodeRef: 'DASH-A', idStatus: done.idStatus, createdAt: AT.a, totalProductsPrice: 26000, discountAmount: 2600, netTotal: 23400,
      taxIncludedTotal: 100, lines: [pizza(2, [{ extraId: 'queso', unitPrice: 1000 }]), { productId: 'prod-soda', name: 'Gaseosa', unitPrice: 5000, quantity: 1 }]
    })

    // B: IVA excluido 1.900 cobrado aparte: el neto de mercancía es 11.900 − 1.900 = 10.000.
    await seedSale(STORE, { pCodeRef: 'DASH-B', idStatus: done.idStatus, createdAt: AT.b, totalProductsPrice: 10000, netTotal: 11900, taxAddedTotal: 1900, lines: [pizza(1)] })
    // Cortesía: línea y complemento valen 0 en el ingreso; la unidad sí cuenta.
    await seedSale(STORE, {
      pCodeRef: 'DASH-GIFT', idStatus: done.idStatus, createdAt: AT.gift, totalProductsPrice: 0, netTotal: 0,
      lines: [{ productId: 'prod-gift', name: 'Postre', unitPrice: 3000, quantity: 1, free: true, extras: [{ extraId: 'crema', unitPrice: 500 }] }]
    })
    await seedSale(STORE, { pCodeRef: 'DASH-OPEN', idStatus: open.idStatus, createdAt: AT.open, totalProductsPrice: 50000, taxIncludedTotal: 500, lines: [pizza(5)] })
    await seedSale(STORE, { pCodeRef: 'DASH-OLD', idStatus: done.idStatus, createdAt: AT.old, totalProductsPrice: 70000, taxIncludedTotal: 700, lines: [pizza(7)] })

    // Devolución completada (gaseosa de A, 4.500 con 50 de impuesto) confirmada en el periodo; otra pendiente no cuenta.
    const refund = (id: string, status: string, confirmedAt: string | null) => db().query(`INSERT INTO ${table('sale_refunds')}
      ("id","idStore","saleId","originalPaymentId","saleReference","cashSessionId","status","scope","amountMinor","reason","requestedBy","requestedAt","confirmedAt","idempotencyKey","requestHash")
      VALUES (:id,:store,:saleId,'pay-1','DASH-A','session-1',:status,'SELECTED',450000,'Sobró','cashier-1',:at,:confirmedAt,:id,'hash')`,
    { replacements: { id, store: STORE, saleId: a.saleId, status, at: REFUND_AT.toISOString(), confirmedAt } })

    await refund('refund-done', 'COMPLETED', REFUND_AT.toISOString())
    await refund('refund-pending', 'PENDING_EXTERNAL', null)
    for (const [id, refundId] of [['item-done', 'refund-done'], ['item-pending', 'refund-pending']]) {
      await db().query(`INSERT INTO ${table('sale_refund_items')} ("id","idStore","refundId","shoppingCartId","quantity","amountMinor","disposition","taxAmountMinor")
        VALUES (:id,:store,:refundId,:line,1,450000,'NO_STOCK',5000)`, { replacements: { id, store: STORE, refundId, line: a.lineIds[1] } })
    }
  })
  afterAll(async () => { await sandbox.teardown() })

  it('las ventas del periodo quedan en dos particiones distintas', async () => {
    const rows = await lazy().seed.saleIndexRows(STORE, '"pCodeRef" IN (:refs)', { refs: ['DASH-A', 'DASH-B'] })

    expect(new Set(rows.map(row => row.partitionKey)).size).toBe(2)
  })

  it('top productos: reparte el descuento por venta y resta la línea devuelta en el periodo', async () => {
    const top = await repo().getTopProducts(filter() as never)

    expect(top.map(({ productName, unitsSold, revenue }) => ({ productName, unitsSold, revenue }))).toEqual([
      // Pizza: (20.000 + 1.000) × 0,9 + 10.000 × (10.000 / 10.000) = 28.900; la venta abierta y la antigua no cuentan.
      { productName: 'Pizza', unitsSold: 3, revenue: 28900 },
      { productName: 'Postre', unitsSold: 1, revenue: 0 },
      { productName: 'Gaseosa', unitsSold: 0, revenue: 0 }
    ])
  })

  it('ventas por categoría: mismas cifras que top productos', async () => {
    const { slices, totalRevenue } = await repo().getSalesByCategory(filter() as never)

    expect(totalRevenue).toBe(28900)
    expect(slices).toEqual([expect.objectContaining({ categoryId: null, revenue: 28900, units: 4, percentage: 100 })])
  })

  it('pedidos recientes: cuenta y pagina desde el índice, detalle de la partición de cada venta', async () => {
    const page = await repo().getRecentOrders(filter({ page: 1, pageSize: 10 }) as never)

    expect(page.total).toBe(3)
    expect(page.rows.map(row => row.code)).toEqual(['DASH-B', 'DASH-GIFT', 'DASH-A'])
    expect(page.rows[2]).toMatchObject({ productSummary: 'Pizza', extraItems: 1, total: 26000, discountAmount: 2600, netTotal: 23400, statusState: 4 })
    expect((await repo().getRecentOrders(filter({ sortBy: 'total', sortDirection: 'ASC' }) as never)).rows.map(row => row.code)).toEqual(['DASH-GIFT', 'DASH-B', 'DASH-A'])
    expect((await repo().getRecentOrders(filter({ page: 2, pageSize: 1 }) as never)).rows.map(row => row.code)).toEqual(['DASH-GIFT'])
    const found = await repo().getRecentOrders(filter({ search: 'dash-a' }) as never)

    expect({ total: found.total, codes: found.rows.map(row => row.code) }).toEqual({ total: 1, codes: ['DASH-A'] })
  })

  it('pedidos recientes: filtra por estado en SQL y devuelve el estado real de cada venta', async () => {
    const open = await repo().getRecentOrders(filter({ statusStates: [0, 1, 2, 3, 5] }) as never)

    expect(open.rows.map(row => row.code)).toEqual(['DASH-OPEN'])
    expect(open.rows[0].statusState).not.toBe(4)
    expect(open.total).toBe(1)
    const every = await repo().getRecentOrders(filter({ statusStates: [0, 1, 2, 3, 4, 5] }) as never)

    expect(every.rows.map(row => row.code)).toEqual(['DASH-B', 'DASH-OPEN', 'DASH-GIFT', 'DASH-A'])
    expect(every).toMatchObject({ total: 4, hasMore: false, nextCursor: null })
    // Sin statusStates: solo concluidas (contrato anterior).
    expect((await repo().getRecentOrders(filter() as never)).rows.map(row => row.code)).toEqual(['DASH-B', 'DASH-GIFT', 'DASH-A'])
  })

  it('pedidos recientes: el cursor recorre las dos particiones sin duplicar ni omitir', async () => {
    const walked: string[] = []
    let after: string | null = null
    let pages = 0

    do {
      const page = await repo().getRecentOrders(filter({ pageSize: 1, statusStates: [0, 1, 2, 3, 4, 5], ...(after ? { after } : {}) }) as never)

      walked.push(...page.rows.map(row => row.code))
      expect(page.hasMore).toBe(page.nextCursor !== null)
      after = page.nextCursor
      pages++
    } while (after && pages < 10)
    expect(walked).toEqual(['DASH-B', 'DASH-OPEN', 'DASH-GIFT', 'DASH-A'])
    // Un cursor manipulado no inyecta SQL: se lee como primera página.
    const forged = await repo().getRecentOrders(filter({ pageSize: 1, after: Buffer.from('1.x\' OR 1=1 --.1').toString('base64url') }) as never)

    expect(forged.rows.map(row => row.code)).toEqual(['DASH-B'])
  })

  it('pedidos recientes: búsqueda parcial sin conteo y comodines literales', async () => {
    const partial = await repo().getRecentOrders(filter({ search: 'dash-' }) as never)

    expect(partial.rows.map(row => row.code)).toEqual(['DASH-B', 'DASH-GIFT', 'DASH-A'])
    expect(partial.total).toBeNull()
    expect((await repo().getRecentOrders(filter({ search: 'DASH_' }) as never)).rows).toEqual([])
    expect((await repo().getRecentOrders(filter({ search: '%' }) as never)).rows).toEqual([])
    // Código exacto fuera del filtro de estado: no aparece.
    expect((await repo().getRecentOrders(filter({ search: 'DASH-OPEN' }) as never)).rows).toEqual([])
  })

  it('ventas mensuales de un producto: producto + complementos por mes; devoluciones solo en unidades', async () => {
    const a = monthIn(AT.a)
    const b = monthIn(AT.b)
    const month = async (productId: string, at: { year: number, month: number }) =>
      (await repo().getProductSalesByMonth(productId, at.year, ZONE)).months[at.month - 1]

    if (a.year === b.year && a.month === b.month) throw new Error('fixture: A y B deben caer en meses distintos')
    expect(await month('prod-pizza', a)).toMatchObject({ unitsSold: 2, grossRevenue: 21000, soldRevenue: 18900, discountedRevenue: 2100 })
    expect(await month('prod-pizza', b)).toMatchObject({ unitsSold: 1, grossRevenue: 10000, soldRevenue: 10000 })
    expect(await month('prod-soda', a)).toMatchObject({ unitsSold: 1, grossRevenue: 5000, soldRevenue: 4500 })
    expect(await month('prod-soda', monthIn(REFUND_AT))).toMatchObject({ refundedUnits: 1 })
    expect(await month('prod-gift', monthIn(AT.gift))).toMatchObject({ unitsSold: 1, grossRevenue: 0, soldRevenue: 0 })
  })

  it('impuesto del periodo = snapshot de ventas concluidas − impuesto devuelto confirmado', async () => {
    const f = filter()

    // 100,00 (A) + 1.900,00 (B) − 50,00 devuelto = 1.950,00.
    expect(await repo().taxCollectedMinor(f.startAt, f.endAt)).toBe(195000n)
  })
})
