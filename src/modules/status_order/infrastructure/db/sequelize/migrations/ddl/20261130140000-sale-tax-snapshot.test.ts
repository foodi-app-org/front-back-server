/** @jest-environment node */
import type { QueryInterface } from 'sequelize'

import {
 down, indexNames, up
} from './20261130140000-sale-tax-snapshot'

const TX = { id: 'tx' }
const fakeQi = (tables: Record<string, Record<string, unknown>>, indexes: string[] = [], dialect = 'sqlite') => {
  const addColumn = jest.fn(async () => undefined)
  const removeColumn = jest.fn(async () => undefined)
  const createTable = jest.fn(async () => undefined)
  const addIndex = jest.fn(async () => undefined)
  const dropTable = jest.fn(async () => undefined)
  const describeTable = jest.fn(async ({ tableName }: { tableName: string }) => {
    if (!tables[tableName]) throw new Error(`No description found for "${tableName}" table`)

    return tables[tableName]
  })
  const showIndex = jest.fn(async () => indexes.map(name => ({ name })))
  const transaction = jest.fn(async (fn: (t: unknown) => Promise<void>) => { await fn(TX) })
  const seqQuery = jest.fn(async (_sql: string, _options?: unknown) => [])

  return {
    qi: { describeTable, addColumn, removeColumn, createTable, addIndex, showIndex, dropTable, sequelize: { getDialect: () => dialect, transaction, query: seqQuery } } as unknown as QueryInterface,
    addColumn, removeColumn, createTable, addIndex, dropTable, transaction, seqQuery
  }
}
const SOLD = ['taxRate', 'taxIncluded', 'taxBase', 'taxAmount', 'taxKind', 'taxAmountPerUnit']
const ORDER = ['taxEngineVersion', 'taxIncludedTotal', 'taxAddedTotal']

describe('migración snapshot fiscal de la venta (TAX-2.3)', () => {
  it('agrega columnas nullable, crea sale_tax_lines e índices', async () => {
    const { qi, addColumn, createTable, addIndex } = fakeQi({ product_models_sold: { pId: {}, taxCode: {} }, orders_statuses: { stPId: {} } })

    await up(qi, 'tenant_a')
    expect(addColumn).toHaveBeenCalledTimes(SOLD.length + ORDER.length)
    for (const column of SOLD) {
      expect(addColumn).toHaveBeenCalledWith({ tableName: 'product_models_sold', schema: 'tenant_a' }, column, expect.objectContaining({ allowNull: true }))
    }
    for (const column of ORDER) {
      expect(addColumn).toHaveBeenCalledWith({ tableName: 'orders_statuses', schema: 'tenant_a' }, column, expect.objectContaining({ allowNull: true }))
    }
    expect(addColumn).not.toHaveBeenCalledWith(expect.anything(), 'taxCode', expect.anything())
    expect(createTable).toHaveBeenCalledWith({ tableName: 'sale_tax_lines', schema: 'tenant_a' }, expect.objectContaining({ saleId: expect.anything(), rate: expect.anything() }))
    const names = indexNames('tenant_a')

    expect(addIndex).toHaveBeenCalledWith(expect.anything(), ['saleId', 'taxCode', 'taxKind', 'rate'], { name: names.sale, unique: true })
    expect(addIndex).toHaveBeenCalledWith(expect.anything(), ['idStore', 'createdAt'], { name: names.storeDate })
  })

  it('idempotente: columnas, tabla e índices existentes → nada', async () => {
    const names = indexNames('tenant_a')
    const { qi, addColumn, createTable, addIndex } = fakeQi({
      product_models_sold: Object.fromEntries(SOLD.map(c => [c, {}])),
      orders_statuses: Object.fromEntries(ORDER.map(c => [c, {}])),
      sale_tax_lines: { id: {} }
    }, [names.sale, names.storeDate])

    await up(qi, 'tenant_a')
    expect(addColumn).not.toHaveBeenCalled()
    expect(createTable).not.toHaveBeenCalled()
    expect(addIndex).not.toHaveBeenCalled()
  })

  it('public no se toca; down quita solo lo presente', async () => {
    const { qi, addColumn, removeColumn, dropTable } = fakeQi({ product_models_sold: { taxRate: {} } })

    await up(qi, 'public')
    await down(qi, 'public')
    expect(addColumn).not.toHaveBeenCalled()
    expect(dropTable).not.toHaveBeenCalled()
    await down(qi, 'tenant_a')
    expect(removeColumn).toHaveBeenCalledTimes(1)
    expect(removeColumn).toHaveBeenCalledWith({ tableName: 'product_models_sold', schema: 'tenant_a' }, 'taxRate')
  })

  it('un error distinto a "tabla inexistente" se propaga', async () => {
    const { qi } = fakeQi({})

    ;(qi.describeTable as jest.Mock).mockRejectedValueOnce(new Error('connection refused'))
    await expect(up(qi, 'tenant_a')).rejects.toThrow('connection refused')
  })
})

describe('R9.05 (DAT-12): índices en Model.init y migración en transacción (PG)', () => {
  it('Postgres: todo el up corre dentro de una transacción', async () => {
    const { qi, addColumn, createTable, addIndex, transaction, seqQuery } = fakeQi({ product_models_sold: { pId: {} }, orders_statuses: { stPId: {} } }, [], 'postgres')

    await up(qi, 'tenant_pg')
    expect(transaction).toHaveBeenCalledTimes(1)
    // H3: lock_timeout local a la transacción, antes de cualquier ALTER.
    expect(seqQuery.mock.calls[0]).toEqual(['SET LOCAL lock_timeout = \'5s\'', { transaction: TX }])
    expect(seqQuery.mock.invocationCallOrder[0]).toBeLessThan(addColumn.mock.invocationCallOrder[0])
    for (const call of [...addColumn.mock.calls, ...createTable.mock.calls] as unknown[][]) expect(call[call.length - 1]).toEqual({ transaction: TX })
    expect(addIndex).toHaveBeenCalledWith(expect.anything(), ['saleId', 'taxCode', 'taxKind', 'rate'], { name: indexNames('tenant_pg').sale, unique: true, transaction: TX })
  })

  it('SQLite real: la migración y Model.init/sync producen el mismo UNIQUE (showIndex)', async () => {
    const { Sequelize } = await import('sequelize')
    const { columnsSaleTaxLine, SALE_TAX_LINE_INDEXES } = await import('../../models/sequelize-sale-tax-line.model')
    const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    const signature = (rows: unknown) => (rows as Array<{ unique: boolean, fields: Array<{ attribute: string }> }>)
      .filter(ix => !ix.fields.every(f => f.attribute === 'id'))
      .map(ix => `${ix.unique ? 'U' : 'I'}:${ix.fields.map(f => f.attribute).join(',')}`).sort()

    try {
      await up(db.getQueryInterface(), 'tenant_a')
      const migrated = signature(await db.getQueryInterface().showIndex({ tableName: 'sale_tax_lines', schema: 'tenant_a' }))

      db.define('sale_tax_lines', { ...columnsSaleTaxLine }, {
        schema: 'tenant_b', freezeTableName: true, timestamps: false,
        indexes: Object.values(SALE_TAX_LINE_INDEXES).map(({ fields, unique }) => ({ name: `tenant_b_${fields.join('_')}`, fields: [...fields], unique }))
      })
      await db.sync()
      const synced = signature(await db.getQueryInterface().showIndex({ tableName: 'sale_tax_lines', schema: 'tenant_b' }))

      expect(migrated).toEqual(['I:idStore,createdAt', 'U:saleId,taxCode,taxKind,rate'])
      expect(synced).toEqual(migrated)
    } finally { await db.close() }
  })

  it('el modelo declara los índices de la migración (sin drift)', async () => {
    const { SequelizeSaleTaxLineModel } = await import('../../models/sequelize-sale-tax-line.model')
    const declared = (SequelizeSaleTaxLineModel.options.indexes ?? []).map(ix => `${ix.unique === true ? 'U' : 'I'}:${(ix.fields as string[]).join(',')}`).sort()

    expect(declared).toEqual(['I:idStore,createdAt', 'U:saleId,taxCode,taxKind,rate'])
  })
})

describe('R9.05 (DAT-13): FK sale_tax_lines → orders_statuses ON DELETE RESTRICT', () => {
  const pg = (constraint: Array<{ valid: boolean }>, orphans: unknown[] = [], dialect = 'postgres') => {
    const sql: string[] = []
    const query = jest.fn(async (text: string) => {
      sql.push(text.replace(/\s+/g, ' ').trim())
      if (text.includes('pg_tables')) return [{ name: 'sale_tax_lines' }, { name: 'orders_statuses' }]
      if (text.includes('pg_constraint')) return constraint
      if (text.includes('LEFT JOIN')) return orphans

      return []
    })
    const transaction = jest.fn(async (fn: (t: unknown) => Promise<void>) => { sql.push('BEGIN'); await fn(TX); sql.push('COMMIT') })

    return { sql, qi: { sequelize: { getDialect: () => dialect, query, transaction } } as unknown as QueryInterface }
  }

  it('sin FK y sin huérfanos → ADD … ON DELETE RESTRICT NOT VALID + VALIDATE', async () => {
    const { up: fk } = await import('./20261201171000-sale-tax-lines-fk-restrict')
    const { sql, qi } = pg([])

    await fk(qi, 't')
    // H3: cada ALTER en su transacción, precedido de SET LOCAL lock_timeout.
    const lock = 'SET LOCAL lock_timeout = \'5s\''

    expect(sql.filter(s => !s.startsWith('SELECT'))).toEqual([
      'BEGIN', lock, 'ALTER TABLE "t"."sale_tax_lines" ADD CONSTRAINT "sale_tax_lines_sale_fk" FOREIGN KEY ("saleId") REFERENCES "t"."orders_statuses" ("stPId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID', 'COMMIT',
      'BEGIN', lock, 'ALTER TABLE "t"."sale_tax_lines" VALIDATE CONSTRAINT "sale_tax_lines_sale_fk"', 'COMMIT'
    ])
  })
  it('huérfanos legacy → queda NOT VALID (sin VALIDATE ni borrado); FK válida → nada; SQLite → nada', async () => {
    const { up: fk } = await import('./20261201171000-sale-tax-lines-fk-restrict')
    const logger = await import('@shared/utils/logger.utils')
    const warn = jest.spyOn(logger, 'LogWarning').mockImplementation(() => undefined)
    const dirty = pg([], [{ saleId: 'S-X' }])

    await fk(dirty.qi, 't')
    expect(dirty.sql.some(s => s.includes('VALIDATE') || s.startsWith('DELETE'))).toBe(false)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('S-X'))
    // H2: el mensaje no promete que re-ejecutar la migración valide la FK.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('npm run repair:unique-indexes -- --schema t'))
    warn.mockRestore()
    const done = pg([{ valid: true }])

    await fk(done.qi, 't')
    expect(done.sql.some(s => s.startsWith('ALTER'))).toBe(false)
    // N31: en SQLite solo LEE (reporta MISSING/huérfanos en repair y diagnostics); nunca altera la tabla.
    const lite = pg([], [], 'sqlite')

    await fk(lite.qi, 't')
    expect(lite.sql.filter(s => !/^\s*(SELECT|PRAGMA)/i.test(s))).toEqual([])
  })
})

describe('H3: 20261201172000 (familia congelada) con lock_timeout en Postgres', () => {
  it('SET LOCAL lock_timeout antes de los addColumn, dentro de la transacción', async () => {
    const { up: freeze } = await import('./20261201165000-freeze-tax-family')
    const { qi, addColumn, transaction, seqQuery } = fakeQi({ product_models_sold: { pId: {} }, sale_tax_lines: { id: {} } }, [], 'postgres')

    await freeze(qi, 'tenant_pg')
    expect(transaction).toHaveBeenCalledTimes(1)
    expect(seqQuery.mock.calls[0]).toEqual(['SET LOCAL lock_timeout = \'5s\'', { transaction: TX }])
    expect(addColumn).toHaveBeenCalledTimes(4)
    for (const call of addColumn.mock.calls as unknown[][]) expect(call[3]).toEqual({ transaction: TX })
    expect(seqQuery.mock.invocationCallOrder[0]).toBeLessThan(addColumn.mock.invocationCallOrder[0])
  })
})
