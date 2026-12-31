/** @jest-environment node */
import { QueryTypes } from 'sequelize'

import { createTenantSandbox } from '../../../../../../modules/cash_management/__tests__/support/tenant-sandbox'
import { performanceIndexName } from '../performance-index'

/**
 * Los índices de consulta existen en el comercio tras migrar, las consultas críticas los usan
 * (EXPLAIN QUERY PLAN) y la migración es idempotente y reversible.
 */
const STORE = 'store-perf-indexes-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-perf-idx' })
const rows = async <T>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> =>
  (await sandbox.db.connect().query(sql, { type: QueryTypes.SELECT, replacements })) as T[]

jest.setTimeout(180_000)

describe('índices de consulta por comercio — integración SQLite', () => {
  const table = (name: string): string => `"${sandbox.db.tenant}.${name}"`
  const plan = async (sql: string): Promise<string> =>
    (await rows<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)).map(row => row.detail).join(' ; ')
  const indexNames = async (): Promise<string[]> =>
    (await rows<{ name: string }>('SELECT name FROM sqlite_master WHERE type = \'index\' AND tbl_name LIKE :prefix', { prefix: `${sandbox.db.tenant}.%` })).map(row => row.name)
  const ix = (tag: string, name: string): string => performanceIndexName(sandbox.db.tenant, tag, name)

  beforeAll(() => sandbox.setup())
  afterAll(() => sandbox.teardown())

  it.each([
    ['producto por código de barras', () => `SELECT * FROM ${table('product_models')} WHERE "ProBarCode" = 'x'`, ['prx', 'barcode']],
    ['producto por referencia', () => `SELECT * FROM ${table('product_models')} WHERE "pCode" = 'x'`, ['prx', 'code']],
    ['productos activos de una categoría', () => `SELECT * FROM ${table('product_models')} WHERE "carProId" = 'x' AND "pState" = 1`, ['prx', 'category']],
    ['extras del producto', () => `SELECT * FROM ${table('products_extras')} WHERE "pId" = 'x'`, ['pex', 'product']],
    ['opcionales del producto', () => `SELECT * FROM ${table('products_optional_extras')} WHERE "pId" = 'x'`, ['pox', 'product']],
    ['subopcionales del grupo', () => `SELECT * FROM ${table('products_sub_optional_extras')} WHERE "opExPid" = 'x'`, ['psx', 'group']],
    ['kardex de una unidad, más reciente primero', () => `SELECT * FROM ${table('stock_history')} WHERE "pId" = 'x' ORDER BY "createdAt" DESC LIMIT 50`, ['shx', 'unit_date']],
    ['kardex por documento de origen', () => `SELECT * FROM ${table('stock_history')} WHERE "sourceDocType" = 'SALE' AND "sourceDocId" = 'x'`, ['shx', 'source']],
    // Aggregates over a date range read only the covering index (20261208110000).
    ['kardex por rango de fechas', () => `SELECT "type", SUM("delta") FROM ${table('stock_history')} WHERE "createdAt" >= '2027-01-01' AND "createdAt" < '2027-04-01' GROUP BY "type"`, ['shx', 'date_cover']]
  ] as Array<[string, () => string, [string, string]]>)('%s usa su índice', async (_label, sql, [tag, name]) => {
    const detail = await plan(sql())

    expect(detail).toMatch(new RegExp(`USING (COVERING )?INDEX ${ix(tag, name)}\\b`))
    expect(detail).not.toMatch(/\bSCAN\b/)
  })

  it('migrar de nuevo no cambia nada y revertir quita solo estos índices', async () => {
    const qi = sandbox.db.connect().getQueryInterface()
    const migrations = [
      require('@modules/products/infrastructure/db/sequelize/migrations/ddl/20261207170100-product-lookup-indexes'),
      require('@modules/product_extra/infrastructure/db/sequelize/migrations/ddl/20261207170200-product-extra-lookup-indexes'),
      require('@modules/product_optional_extra/infrastructure/db/sequelize/migrations/ddl/20261207170300-product-optional-lookup-indexes'),
      require('@modules/product_sub_optional_extra/infrastructure/db/sequelize/migrations/ddl/20261207170400-product-sub-optional-lookup-indexes'),
      require('@modules/stock/infrastructure/db/sequelize/migrations/ddl/20261207170500-stock-history-lookup-indexes'),
      require('@modules/stock/infrastructure/db/sequelize/migrations/ddl/20261208110000-stock-history-date-cover')
    ]
    const before = (await indexNames()).sort()

    for (const migration of migrations) await migration.up(qi, sandbox.db.tenant)
    expect((await indexNames()).sort()).toEqual(before)

    // The covering kardex index replaces the date-only one: one index fewer than the sum.
    const added = migrations.reduce((total, migration) => total + migration.INDEXES.length, 0) - 1

    for (const migration of [...migrations].reverse()) await migration.down(qi, sandbox.db.tenant)
    expect(await indexNames()).toHaveLength(before.length - added)
    for (const migration of migrations) await migration.up(qi, sandbox.db.tenant)
    expect((await indexNames()).sort()).toEqual(before)
  })

  it('no indexa las copias heredadas de public y los nombres no chocan entre comercios', async () => {
    const qi = sandbox.db.connect().getQueryInterface()
    const migration = require('@modules/products/infrastructure/db/sequelize/migrations/ddl/20261207170100-product-lookup-indexes')

    await migration.up(qi, 'public')
    const publicIndexes = await rows<{ name: string }>('SELECT name FROM sqlite_master WHERE type = \'index\' AND tbl_name = \'public.product_models\' AND name LIKE \'prx_%\'')

    expect(publicIndexes).toHaveLength(0)
    expect(performanceIndexName('tenant_a', 'prx', 'code')).not.toBe(performanceIndexName('tenant_b', 'prx', 'code'))
  })
})
