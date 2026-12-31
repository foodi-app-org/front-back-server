/** @jest-environment node */
import type { SqlPort } from '@shared/infrastructure/persistence/partitioning'
import { QueryTypes, Sequelize } from 'sequelize'

import { insertSales, saleHistorySchema } from '../../../__tests__/support/sale-history-fixture'

const S = 'tenant_store-q'
const T = (n: string) => `"${S}.${n}"`

describe('historial de ventas por trimestre (SQLite real)', () => {
  let db: Sequelize
  const port = (): SqlPort => ({
    dialect: 'sqlite',
    query: async (sql, params) => await db.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} }) as never,
    exec: async (sql, params) => { await db.query(sql, { replacements: params ?? {} }) },
    table: name => T(name)
  })
  const rows = async <R = Record<string, unknown>>(sql: string) => await db.query(sql, { type: QueryTypes.SELECT }) as R[]
  const lazy = () => ({
    ...(require('@modules/partitioning/main/partition-catalog') as typeof import('@modules/partitioning/main/partition-catalog')),
    ...(require('../sale-history.quarters') as typeof import('../sale-history.quarters'))
  })

  beforeEach(async () => {
    db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    await db.query('PRAGMA foreign_keys = ON')
    await saleHistorySchema(db, S)
    // Bogotá: 2026-09-30 23:30 local = 2026-10-01 04:30Z → Q3; 2026-10-01 05:00Z → Q4.
    await insertSales(db, S, [
      { id: 'q3', status: 'ok', createdAt: '2026-10-01 04:30:00.000 +00:00', netTotal: 1000.5, units: 2 },
      { id: 'q4a', status: 'ok', createdAt: '2026-10-01 05:00:00.000 +00:00', netTotal: 2000, units: 1 },
      { id: 'q4b', status: 'ok', createdAt: '2026-12-31 12:00:00.000 +00:00', netTotal: 3000.25, units: 3 },
      { id: 'q1', status: 'ok', createdAt: '2027-02-10 12:00:00.000 +00:00', netTotal: 400, units: 1 }
    ])
    // Parts of every kind, hanging from q4b's line.
    const [line] = await rows<{ lineNo: number }>(`SELECT l."lineNo" FROM ${T('sale_line_p_all')} l JOIN ${T('sale_p_all')} s ON s."saleNo" = l."saleNo" WHERE s."saleId" = 'q4b'`)
    const [sale] = await rows<{ saleNo: number }>(`SELECT "saleNo" FROM ${T('sale_p_all')} WHERE "saleId" = 'q4b'`)

    await db.query(`INSERT INTO ${T('sale_line_extra_p_all')} ("lineNo","extraId","name","unitPrice","quantity") VALUES (${line.lineNo},'x','Queso',1500.5,2)`)
    await db.query(`INSERT INTO ${T('sale_line_optional_p_all')} ("optionalNo","lineNo","optionalId","name") VALUES (77,${line.lineNo},'o','Salsa')`)
    await db.query(`INSERT INTO ${T('sale_line_sub_optional_p_all')} ("optionalNo","subOptionalId","code","groupCode","name") VALUES (77,'so','c','g','Rosada')`)
    await db.query(`INSERT INTO ${T('sale_tax_p_all')} ("saleNo","taxCode","taxKind","rate","base","tax","lineCount") VALUES (${sale.saleNo},'IVA_19','PERCENT',19,2521.22,479.03,1)`)
    await db.query(`INSERT INTO ${T('sale_board_history_p_all')} ("saleNo","fromStatusId","toStatusId","movedBy","atMs") VALUES (${sale.saleNo},'a','b','u',1)`)
  })
  afterEach(async () => { await db.close() })

  it('mueve cada venta con sus partes a su trimestre de Bogotá, conserva sumas y deja ALL vacía', async () => {
    const { splitSaleHistoryByQuarter, partitionRegistry, partitionRouter } = lazy()
    const result = await db.transaction(async () => splitSaleHistoryByQuarter(port(), partitionRegistry, partitionRouter, new Date('2027-03-01T00:00:00Z')))

    expect(result).toEqual({ activated: true, activeFrom: '2026-07-01T05:00:00.000Z', moved: { '2026Q3': 1, '2026Q4': 2, '2027Q1': 1 } })
    expect(await rows(`SELECT "saleId","partitionKey" FROM ${T('sale_index')} ORDER BY "saleId"`)).toEqual([
      { saleId: 'q1', partitionKey: '2027Q1' }, { saleId: 'q3', partitionKey: '2026Q3' }, { saleId: 'q4a', partitionKey: '2026Q4' }, { saleId: 'q4b', partitionKey: '2026Q4' }
    ])
    for (const t of ['sale', 'sale_line', 'sale_line_extra', 'sale_line_optional', 'sale_line_sub_optional', 'sale_tax', 'sale_board_history']) {
      expect((await rows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${T(`${t}_p_all`)}`))[0].n).toBe(0)
    }
    expect((await rows(`SELECT "name" FROM ${T('sale_line_sub_optional_p_2026_q4')}`))).toEqual([{ name: 'Rosada' }])
    expect((await rows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${T('sale_line_p_2026_q4')}`))[0].n).toBe(2)
    expect(await rows('PRAGMA foreign_key_check')).toEqual([])
    // A new sale goes to its quarter; the light-history projections see every partition.
    const t = await partitionRouter.forWrite(port(), 'sale_history', new Date('2027-04-02T15:00:00Z'))

    expect(t.partitionKey).toBe('2027Q2')
    const views = await (require('../sale-history.views') as typeof import('../sale-history.views')).saleHistoryViews(port(), 'store-q')

    expect((await rows<{ n: number, net: number }>(`SELECT COUNT(*) AS n, SUM("netTotal") AS net FROM ${views.orders} o`))[0]).toEqual({ n: 4, net: 6400.75 })
  })

  it('es idempotente y sin ventas activa desde el trimestre actual', async () => {
    const { splitSaleHistoryByQuarter, partitionRegistry, partitionRouter } = lazy()

    await db.transaction(async () => splitSaleHistoryByQuarter(port(), partitionRegistry, partitionRouter))
    expect(await db.transaction(async () => splitSaleHistoryByQuarter(port(), partitionRegistry, partitionRouter))).toMatchObject({ activated: false })

    const empty = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })

    await saleHistorySchema(empty, S)
    const emptyPort: SqlPort = { ...port(), query: async (sql, params) => await empty.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} }) as never, exec: async (sql, params) => { await empty.query(sql, { replacements: params ?? {} }) } }

    expect(await splitSaleHistoryByQuarter(emptyPort, partitionRegistry, partitionRouter, new Date('2026-12-08T18:00:00Z')))
      .toEqual({ activated: true, activeFrom: '2026-10-01T05:00:00.000Z', moved: {} })
    await empty.close()
  })
})
