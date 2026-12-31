/**
 * @file report-data.integration.test.ts
 * @description Integration tests that run the REAL report SQL (the exact
 * builders used by ReportDataService) against an in-memory SQLite database.
 *
 * No new dependency is introduced: sequelize + sqlite3 are already present. A
 * dedicated in-memory connection is created and seeded with the minimal columns
 * each query touches, under a tenant-qualified table naming (`"<tenant>.<table>"`) that
 * mirrors production, with the sales in the partitioned light history (SQLite has no schemas, the name is a literal
 * table name here).
 *
 * Verifies, end to end on real SQL:
 *  - inventory.current: active + manageStock=true (products and extras).
 *  - products.catalog: all items (active and inactive), flagged.
 *  - products.lowStock: active + manageStock=true + stock <= threshold.
 *  - sales.byProduct: base product line + independent extra lines, several
 *    units and several extras, with parent attribution and NO double counting.
 */

import { QueryTypes, Sequelize } from 'sequelize'

import { insertSales, saleHistorySchema } from '../../status_order/__tests__/support/sale-history-fixture'
import { REPORT_DEFINITIONS } from '../domain/catalog/report-catalog'
import {
  combineSalesByProductRows,
  reportSql,
  ReportSqlModels
} from '../infrastructure/data/report-data.helpers'

const T = 'tenant_reports'
/** Sales live in the light history (ADR-P10): every partition of the tenant is passed to the builders. */
let MODELS: ReportSqlModels
const ACTIVE = 1
const INACTIVE = 0
const THRESHOLD = 5
const CONCLUDED = 4
const RANGE = { startAt: '2026-01-01 00:00:00.000 +00:00', endAt: '2027-01-01 00:00:00.000 +00:00' }
// sale_refunds.confirmedAt is ISO text: the refund window is bound in that format.
const REFUND_RANGE = { refundStart: '2026-01-01T00:00:00.000Z', refundEnd: '2027-01-01T00:00:00.000Z' }
let db: Sequelize
const run = async (sql: string, replacements: Record<string, unknown> = {}): Promise<any[]> =>
  db.query(sql, { type: QueryTypes.SELECT, replacements }) as Promise<any[]>

beforeAll(async () => {
  db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })

  // Minimal schemas covering only the columns the report SQL reads.
  await db.query(`CREATE TABLE "${T}.product_models" (
    "pId" TEXT PRIMARY KEY, "pCode" TEXT, "pName" TEXT, "ProPrice" REAL,
    "vat" REAL, "stock" INTEGER, "manageStock" INTEGER, "pState" INTEGER,
    "minStock" INTEGER DEFAULT 0, "maxStock" INTEGER
  );`)
  await db.query(`CREATE TABLE "${T}.products_extras" (
    "exPid" TEXT PRIMARY KEY, "pId" TEXT, "extraName" TEXT, "extraPrice" REAL,
    "stock" INTEGER, "manageStock" INTEGER, "exState" INTEGER
  );`)
  await saleHistorySchema(db, T)
  await db.query(`CREATE TABLE "${T}.sale_refunds" (
    "id" TEXT PRIMARY KEY, "saleId" TEXT, "status" TEXT, "confirmedAt" TEXT
  );`)
  await db.query(`CREATE TABLE "${T}.sale_refund_items" (
    "id" TEXT PRIMARY KEY, "refundId" TEXT, "shoppingCartId" TEXT, "quantity" INTEGER, "amountMinor" INTEGER
  );`)
  await db.query(`CREATE TABLE "${T}.orders_statuses_types" (
    "idStatus" TEXT PRIMARY KEY, "state" INTEGER
  );`)

  // ---- Catalog: products (active burger managing stock, inactive soda) ----
  // pan: own minStock=10 > stock 6 -> low by its own minimum (store threshold 5 would not flag it).
  await db.query(`INSERT INTO "${T}.product_models" VALUES
    ('p-burger','B01','Hamburguesa',10000,0,8,1,${ACTIVE},0,NULL),
    ('p-soda','S01','Gaseosa inactiva',4000,0,2,1,${INACTIVE},0,NULL),
    ('p-pan','P01','Pan artesanal',2000,0,6,1,${ACTIVE},10,NULL);`)

  // ---- Catalog: extras ----
  // queso: active, manageStock=true, stock=3 (LOW)
  // tocineta: active, manageStock=true, stock=20 (not low)
  // salsa: active, manageStock=FALSE (not inventory)
  // aros: INACTIVE, manageStock=true, stock=1 (inactive -> excluded from current)
  // e-hielo: extra ACTIVO con stock, pero de un producto DESACTIVADO (p-soda): no es inventario ni stock bajo.
  await db.query(`INSERT INTO "${T}.products_extras" VALUES
    ('e-queso','p-burger','Queso',3000,3,1,${ACTIVE}),
    ('e-tocineta','p-burger','Tocineta',2000,20,1,${ACTIVE}),
    ('e-salsa','p-burger','Salsa',1000,0,0,${ACTIVE}),
    ('e-aros','p-burger','Aros inactivos',1500,1,1,${INACTIVE}),
    ('e-hielo','p-soda','Hielo de producto desactivado',500,1,1,${ACTIVE});`)

  // ---- Sales history: one concluded order with 2 burgers + extras ----
  await db.query(`INSERT INTO "${T}.orders_statuses_types" VALUES ('st-done',${CONCLUDED}), ('st-pending',1);`)
  // Header consolidated total = base (2*10000) + extras (2*3000 + 1*2000) = 28000.
  // Base line c1: 2 burgers @ 10000 = 20000; extras on it: 2 queso @3000 + 1 tocineta @2000 = 8000.
  await insertSales(db, T, [{
    id: 'sale-1', ref: 'T-001', status: 'st-done', createdAt: '2026-06-01 12:00:00.000 +00:00', totalProductsPrice: 28000, netTotal: 28000,
    lines: [{ lineId: 'c1', productId: 'p-burger', name: 'Hamburguesa', unitPrice: 10000, quantity: 2,
      extras: [{ name: 'Queso', unitPrice: 3000, quantity: 2 }, { name: 'Tocineta', unitPrice: 2000, quantity: 1 }] }]
  }])
  const { salePartitionKeys, salePartitionTables } = require('../../status_order/infrastructure/persistence/sale-history.views') as typeof import('../../status_order/infrastructure/persistence/sale-history.views')
  const port = { query: async (sql: string, params?: Record<string, unknown>) => await db.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} }) as never[], table: (name: string) => `"${T}.${name}"` }
  const parts = await salePartitionTables(port, await salePartitionKeys(port, { all: true }))

  MODELS = { PRODUCT_MODEL: 'product_models', EXTRA_PRODUCT_MODEL: 'products_extras', ORDER_STATUS_TYPE_MODEL: 'orders_statuses_types', PAYMENT_METHOD_MODEL: 'payment_methods', parts, refundParts: parts }
})

afterAll(async () => {
  await db.close()
})

describe('inventory.current (REAL SQL): only active + manageStock=true', () => {
  it('products: includes active burger, excludes inactive soda', async () => {
    const rows = await run(reportSql.inventoryCurrentProducts(T, MODELS), { active: ACTIVE })
    const names = rows.map((r) => r.name)

    expect(names).toContain('Hamburguesa')
    expect(names).not.toContain('Gaseosa inactiva')
  })

  it('extras: includes active stock-managed, excludes manageStock=false and inactive', async () => {
    const rows = await run(reportSql.inventoryCurrentExtras(T, MODELS), { active: ACTIVE })
    const names = rows.map((r) => r.name)

    expect(names).toEqual(expect.arrayContaining(['Queso', 'Tocineta']))
    expect(names).not.toContain('Salsa') // manageStock=false
    expect(names).not.toContain('Aros inactivos') // inactive
    expect(names).not.toContain('Hielo de producto desactivado') // su producto está desactivado
  })
})

describe('products.catalog (REAL SQL): all items, active flag preserved', () => {
  it('includes inactive products and ALL extras (incl. manageStock=false)', async () => {
    const products = await run(reportSql.catalogProducts(T, MODELS))
    const extras = await run(reportSql.catalogExtras(T, MODELS))

    expect(products.map((r) => r.name)).toEqual(expect.arrayContaining(['Hamburguesa', 'Gaseosa inactiva']))
    expect(extras.map((r) => r.name)).toEqual(
      expect.arrayContaining(['Queso', 'Tocineta', 'Salsa', 'Aros inactivos'])
    )
    // Active flag is derived correctly from state.
    const soda = products.find((r) => r.name === 'Gaseosa inactiva')

    expect(Number(soda.pState)).toBe(INACTIVE)
    const aros = extras.find((r) => r.name === 'Aros inactivos')

    expect(Number(aros.exState)).toBe(INACTIVE)
  })
})

describe('products.lowStock (REAL SQL): active + manageStock=true + stock<=threshold', () => {
  it('products: burger (8, no own minimum) is not low with the store threshold (5)', async () => {
    const rows = await run(reportSql.lowStockProducts(T, MODELS), { active: ACTIVE, threshold: THRESHOLD })

    expect(rows.map((r) => r.name)).not.toContain('Hamburguesa')
  })

  it('products: the store threshold from settings applies (threshold 10 flags the burger)', async () => {
    const rows = await run(reportSql.lowStockProducts(T, MODELS), { active: ACTIVE, threshold: 10 })

    expect(rows.map((r) => r.name)).toContain('Hamburguesa')
  })

  it('products: a product\'s own minStock wins over the store threshold', async () => {
    const rows = await run(reportSql.lowStockProducts(T, MODELS), { active: ACTIVE, threshold: THRESHOLD })

    expect(rows.map((r) => r.name)).toContain('Pan artesanal')
  })

  it('extras: Queso (3) is low; Tocineta (20) is not; Salsa/Aros excluded', async () => {
    const rows = await run(reportSql.lowStockExtras(T, MODELS), { active: ACTIVE, threshold: THRESHOLD })
    const names = rows.map((r) => r.name)

    expect(names).toContain('Queso')
    expect(names).not.toContain('Tocineta')
    expect(names).not.toContain('Salsa') // manageStock=false
    expect(names).not.toContain('Aros inactivos') // inactive
    expect(names).not.toContain('Hielo de producto desactivado') // su producto está desactivado
  })
})

describe('sales.byProduct (REAL SQL): base + extras, no double counting', () => {
  it('base product counts units and base revenue only (no extras folded in)', async () => {
    const base = await run(reportSql.salesByProductBase(T, MODELS), { concluded: CONCLUDED, ...RANGE, ...REFUND_RANGE })

    expect(base).toHaveLength(1)
    expect(base[0].product).toBe('Hamburguesa')
    expect(Number(base[0].units)).toBe(2)
    expect(Number(base[0].total)).toBe(20000) // 2 * 10000, NOT 20000 + 8000
  })

  it('extras are independent lines with parent attribution and correct totals', async () => {
    const extras = await run(reportSql.salesByProductExtras(T, MODELS), { concluded: CONCLUDED, ...RANGE, ...REFUND_RANGE })
    const queso = extras.find((r) => r.product === 'Queso')
    const tocineta = extras.find((r) => r.product === 'Tocineta')

    expect(Number(queso.units)).toBe(2)
    expect(Number(queso.total)).toBe(6000) // 2 * 3000
    expect(queso.parent).toBe('Hamburguesa')
    expect(Number(tocineta.units)).toBe(1)
    expect(Number(tocineta.total)).toBe(2000)
    expect(tocineta.parent).toBe('Hamburguesa')
  })

  it('combined grand total = base + extras, each counted once (26000)', async () => {
    const base = await run(reportSql.salesByProductBase(T, MODELS), { concluded: CONCLUDED, ...RANGE, ...REFUND_RANGE })
    const extras = await run(reportSql.salesByProductExtras(T, MODELS), { concluded: CONCLUDED, ...RANGE, ...REFUND_RANGE })
    const rows = combineSalesByProductRows(base as any, extras as any)
    const grand = rows.reduce((acc, r) => acc + r.total, 0)

    // Breakdown: 20000 (burger base) + 6000 (queso) + 2000 (tocineta) = 28000,
    // which equals the order header totalProductsPrice (28000). The breakdown
    // sums each component exactly once: base once, each extra once. No value is
    // duplicated between the parent product row and the extra rows.
    expect(grand).toBe(28000)
    // No duplication: the burger row total is exactly its base revenue.
    const burger = rows.find((r) => r.type === 'Producto')

    expect(burger?.total).toBe(20000)
    expect(rows.filter((r) => r.type === 'Complemento')).toHaveLength(2)
  })

  it('topProducts limit applies after merging product + extra ranking', async () => {
    const base = await run(reportSql.salesByProductBase(T, MODELS), { concluded: CONCLUDED, ...RANGE, ...REFUND_RANGE })
    const extras = await run(reportSql.salesByProductExtras(T, MODELS), { concluded: CONCLUDED, ...RANGE, ...REFUND_RANGE })
    const top = combineSalesByProductRows(base as any, extras as any, 2)

    expect(top).toHaveLength(2)
    // Burger(2 units) and Queso(2 units) tie at the top; both are units=2.
    expect(top.every((r) => r.units === 2)).toBe(true)
  })
})

describe('catalog columns match the produced row keys (exporter consistency)', () => {
  const catalogKeys = (id: string): Set<string> => {
    const def = REPORT_DEFINITIONS.find((d) => d.id === id)

    if (!def) throw new Error(id)

    return new Set(def.availableFields.map((f) => f.key))
  }
  // Every column declared in the catalog must be a key the row produces, and
  // every row key must be a declared column. The XLSX/CSV exporter maps by
  // column.key, so any mismatch would silently drop data or emit blanks.
  const assertColumnsMatchRows = (id: string, rows: any[]) => {
    const cols = catalogKeys(id)

    expect(rows.length).toBeGreaterThan(0)
    const rowKeys = new Set(Object.keys(rows[0]))

    for (const c of cols) expect(rowKeys.has(c)).toBe(true)
    for (const k of rowKeys) expect(cols.has(k)).toBe(true)
  }

  it('inventory.current rows expose exactly the catalog columns', async () => {
    const products = await run(reportSql.inventoryCurrentProducts(T, MODELS), { active: ACTIVE })
    const rows = products.map((r) => ({
      type: 'Producto', code: r.code, name: r.name, stock: r.stock, status: 'Disponible', price: r.price, value: 0
    }))

    assertColumnsMatchRows('inventory.current', rows)
  })

  it('products.catalog rows expose exactly the catalog columns', async () => {
    const products = await run(reportSql.catalogProducts(T, MODELS))
    const rows = products.map((r) => ({
      type: 'Producto', code: r.code, name: r.name, price: r.price,
      vat: r.vat, stock: r.stock, manageStock: Boolean(r.manageStock), status: 'Disponible', active: true
    }))

    assertColumnsMatchRows('products.catalog', rows)
  })

  it('products.lowStock rows expose exactly the catalog columns', async () => {
    const extras = await run(reportSql.lowStockExtras(T, MODELS), { active: ACTIVE, threshold: THRESHOLD })
    const rows = extras.map((r) => ({ type: 'Complemento', code: r.code, name: r.name, stock: r.stock, minimum: THRESHOLD, status: 'Stock bajo' }))

    assertColumnsMatchRows('products.lowStock', rows)
  })

  it('sales.byProduct rows expose exactly the catalog columns', async () => {
    const base = await run(reportSql.salesByProductBase(T, MODELS), { concluded: CONCLUDED, ...RANGE, ...REFUND_RANGE })
    const extras = await run(reportSql.salesByProductExtras(T, MODELS), { concluded: CONCLUDED, ...RANGE, ...REFUND_RANGE })
    const rows = combineSalesByProductRows(base as any, extras as any)

    assertColumnsMatchRows('sales.byProduct', rows)
    assertColumnsMatchRows('sales.topProducts', rows)
  })
})

describe('sales.byProduct (REAL SQL): refunded lines are subtracted in the period they are confirmed', () => {
  beforeAll(async () => {
    // One of the two burgers returned (with its share of extras), plus a pending and a cancelled refund that must not count.
    await db.query(`INSERT INTO "${T}.sale_refunds" VALUES
      ('r1','sale-1','COMPLETED','2026-06-02T10:00:00.000Z'),
      ('r2','sale-1','PENDING_EXTERNAL',NULL),
      ('r3','sale-1','CANCELLED',NULL),
      ('r-old','sale-1','COMPLETED','2025-12-31T23:59:59.000Z');`)
    await db.query(`INSERT INTO "${T}.sale_refund_items" VALUES
      ('i1','r1','c1',1,1400000), ('i2','r2','c1',1,1400000), ('i3','r3','c1',1,1400000), ('i-old','r-old','c1',1,1400000);`)
  })
  afterAll(async () => {
    await db.query(`DELETE FROM "${T}.sale_refund_items";`)
    await db.query(`DELETE FROM "${T}.sale_refunds";`)
  })

  it('base: units and revenue net of the completed refund confirmed in the period', async () => {
    const base = await run(reportSql.salesByProductBase(T, MODELS), { concluded: CONCLUDED, ...RANGE, ...REFUND_RANGE })

    expect(Number(base[0].units)).toBe(1)
    expect(Number(base[0].total)).toBe(10000)
  })

  it('extras: the share of the returned unit leaves with it', async () => {
    const extras = await run(reportSql.salesByProductExtras(T, MODELS), { concluded: CONCLUDED, ...RANGE, ...REFUND_RANGE })
    const queso = extras.find((r) => r.product === 'Queso')
    const tocineta = extras.find((r) => r.product === 'Tocineta')

    expect(Number(queso.units)).toBe(1)
    expect(Number(queso.total)).toBe(3000)
    expect(Number(tocineta.units)).toBe(0.5)
    expect(Number(tocineta.total)).toBe(1000)
  })
})
