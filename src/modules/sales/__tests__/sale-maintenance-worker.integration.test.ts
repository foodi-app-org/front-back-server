/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Background upkeep of the sale aggregates (sale-maintenance-worker.ts) on a real tenant (SQLite,
 * tenant migrations): the counters follow the real seed path, the reconciliation repairs an
 * altered counter and reports a sale_index row whose amounts differ from its header; totalSales
 * reads only the counters (no write) and matches the live computation.
 */
const STORE = 'store-sale-maint-it'
const sandbox = createTenantSandbox(STORE, { id: 'cashier-1' })

jest.setTimeout(120_000)

describe('Mantenimiento en segundo plano de agregados de ventas (SQLite)', () => {
  const lazy = () => ({
    seed: require('../../status_order/__tests__/support/seed-sale') as typeof import('../../status_order/__tests__/support/seed-sale'),
    totals: require('../infrastructure/persistence/sale-totals') as typeof import('../infrastructure/persistence/sale-totals'),
    worker: require('../infrastructure/sale-maintenance-worker') as typeof import('../infrastructure/sale-maintenance-worker'),
    ports: require('@shared/infrastructure/persistence/partitioning') as typeof import('@shared/infrastructure/persistence/partitioning'),
    stock: require('../../stock/infrastructure/repositories/sequelize.controller.repository') as typeof import('../../stock/infrastructure/repositories/sequelize.controller.repository')
  })
  const db = () => sandbox.db.connect()
  const port = () => lazy().ports.sequelizeSqlPort(STORE, null, db())
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  let done = ''

  beforeAll(async () => {
    await sandbox.setup()
    const states = await port().query<{ idStatus: string, state: number }>(`SELECT "idStatus", "state" FROM ${table('order_status_types')}`)
    done = states.find(s => Number(s.state) === 4)!.idStatus
    const other = states.find(s => Number(s.state) !== 4)!.idStatus
    const { seedSale } = lazy().seed
    await seedSale(STORE, { pCodeRef: 'MW-1', idStatus: done, createdAt: new Date(), totalProductsPrice: 30000.5, discountAmount: 3000.25, netTotal: 27000.25 })
    await seedSale(STORE, { pCodeRef: 'MW-2', idStatus: done, createdAt: new Date(), totalProductsPrice: 0, netTotal: 0 })
    await seedSale(STORE, { pCodeRef: 'MW-3', idStatus: done, createdAt: new Date(), totalProductsPrice: 1000, netTotal: null })
    await seedSale(STORE, { pCodeRef: 'MW-4', idStatus: other, createdAt: new Date(), totalProductsPrice: 777, netTotal: 777 })
  })
  afterAll(async () => { await sandbox.teardown() })

  const repository = () => {
    return new (lazy().stock.SequelizeStockRepository)(sandbox.db.tenant)
  }

  it('totalSales lee los contadores: exacto al centavo, sin escribir nada', async () => {
    const changesBefore = await port().query<{ n: number }>('SELECT total_changes() AS "n"')
    const result = await repository().findTotalSales()
    const changesAfter = await port().query<{ n: number }>('SELECT total_changes() AS "n"')
    expect(result).toEqual({ success: true, message: expect.any(String), totalSales: 31000.5, totalDiscount: 3000.25, totalRefunds: 0, netTotal: 28000.25 })
    expect(await repository().findTotalSalesSold()).toBe(3)
    expect(Number(changesAfter[0].n)).toBe(Number(changesBefore[0].n))
    expect(await lazy().totals.compareSaleTotals(port())).toEqual([])
  })

  it('la cabecera modificada (sin cambio de estado) mueve el índice y los contadores (trigger de la plantilla v3)', async () => {
    const header = await lazy().seed.salePartitionOf(sandbox.db.tenant, 'MW-3')
    await db().query(`UPDATE "${header}" SET "discountAmount" = 100, "netTotal" = 900 WHERE "pCodeRef" = 'MW-3'`)
    const result = await repository().findTotalSales()
    expect(result).toMatchObject({ totalSales: 31000.5, totalDiscount: 3100.25, netTotal: 27900.25 })
    expect(await lazy().totals.compareSaleTotals(port())).toEqual([])
  })

  it('la conciliación repara un contador alterado y reporta un índice distinto de su cabecera', async () => {
    const maintenance = lazy().worker.startSaleMaintenance({ rollupMs: 0, reconcileMs: 0, db: db(), stores: async () => [STORE] })
    expect((await maintenance.reconcile())[STORE]).toMatchObject({ differences: [], repaired: false, indexMismatches: 0 })
    await db().query(`UPDATE ${table('sale_totals')} SET "grossMinor" = "grossMinor" + 7 WHERE "idStatus" = :done`, { replacements: { done } })
    const repaired = (await maintenance.reconcile())[STORE]
    expect(repaired).toMatchObject({ repaired: true, differences: [{ idStatus: done, column: 'grossMinor', counter: expect.any(String), expected: expect.any(String) }] })
    expect(await lazy().totals.compareSaleTotals(port())).toEqual([])
    await db().query(`UPDATE ${table('sale_index')} SET "netMinor" = "netMinor" + 1 WHERE "pCodeRef" = 'MW-1'`)
    expect((await maintenance.reconcile())[STORE]).toMatchObject({ indexMismatches: 1, repaired: false })
    expect(maintenance.last()[STORE].indexMismatches).toBe(1)
    await maintenance.stop()
  })
  it('rollupSourceTable: solo el índice de ventas y las particiones del trimestre en curso', () => {
    const { rollupSourceTable } = lazy().worker
    const now = new Date('2026-12-20T07:00:00Z')

    expect(['t.sale_index', 't.sale_p_2026_q4', 't.sale_line_p_2026_q4', 't.sale_line_extra_p_2026_q4'].every(name => rollupSourceTable(name, now))).toBe(true)
    expect(['t.sale_p_2026_q3', 't.sale_line_optional_p_2026_q4', 't.sale_payments', 't.sale_index_x'].some(name => rollupSourceTable(name, now))).toBe(false)
    // Trimestre en la zona del negocio (America/Bogota), como se nombran las particiones: 31-mar 20:00 local = 1-abr 01:00 UTC.
    const edge = new Date('2026-04-01T01:00:00Z')

    expect(rollupSourceTable('t.sale_p_2026_q1', edge)).toBe(true)
    expect(rollupSourceTable('t.sale_p_2026_q2', edge)).toBe(false)
  })

  it('antes de cada recálculo re-analiza sus tablas fuente si crecieron (regresión etapa 6: estadísticas de «1 fila»)', async () => {
    const { seedSale } = lazy().seed

    await db().query('ANALYZE')
    const index = `${sandbox.db.tenant}.sale_index`
    const before = Number(String((await db().query(`SELECT "stat" FROM sqlite_stat1 WHERE "tbl" = '${index}' LIMIT 1`, { plain: true }) as { stat: string }).stat).split(' ')[0])

    for (let i = 0; i < 2 * Math.max(before, 200); i++) await seedSale(STORE, { pCodeRef: `MW-S${i}`, idStatus: done, createdAt: new Date(), totalProductsPrice: 1, netTotal: 1 })
    const maintenance = lazy().worker.startSaleMaintenance({ db: db(), stores: async () => [STORE], rollupMs: 0, reconcileMs: 0 })

    await maintenance.rollup()
    await maintenance.stop()
    const after = Number(String((await db().query(`SELECT "stat" FROM sqlite_stat1 WHERE "tbl" = '${index}' LIMIT 1`, { plain: true }) as { stat: string }).stat).split(' ')[0])

    expect(after).toBeGreaterThan(before * 2)
  })
})
