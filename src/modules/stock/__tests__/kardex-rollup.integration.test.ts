/** @jest-environment node */
import { QueryTypes, Sequelize } from 'sequelize'

import {
 aggregateMovementsByMonth, describeStockMovement, type StockMovementView
} from '../domain/stock-movement'
import {
 compareKardexRollup, installKardexRollup, kardexBalanceSql, kardexMonths, type KardexSqlPort
} from '../infrastructure/persistence/kardex-rollup'

/**
 * Kardex rollup on real SQLite: monthly totals read from the rollup equal, exactly, the previous
 * live aggregation (describeStockMovement + aggregateMovementsByMonth) for random movements in both
 * stored date formats, several zones, updates, deletions and malformed meta.
 */
const T = 'tenant_kardex'
const port = (db: Sequelize): KardexSqlPort => ({
  table: (name: string) => `"${T}.${name}"`,
  query: async <R = Record<string, unknown>>(sql: string, params: Record<string, unknown> = {}) =>
    await db.query(sql, { type: QueryTypes.SELECT, replacements: params }) as R[],
  exec: async (sql: string, params: Record<string, unknown> = {}) => { await db.query(sql, { replacements: params }) }
})
let seed = 20261209
const rnd = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648

 return seed / 2147483648 }
const pick = <V>(xs: readonly V[]): V => xs[Math.floor(rnd() * xs.length)]

describe('acumulado del kardex por franja (SQLite)', () => {
  let db: Sequelize
  const rows: Array<{ id: string, pId: string, delta: number, type: string, meta: string | null, createdAt: string | null }> = []

  beforeAll(async () => {
    db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    await db.query(`CREATE TABLE "${T}.stock_history" ("id" UUID PRIMARY KEY, "pId" VARCHAR(36) NOT NULL, "delta" INTEGER NOT NULL,
      "type" VARCHAR(32) NOT NULL, "meta" TEXT, "createdAt" DATETIME, "updatedAt" DATETIME)`)
    // La mitad antes de instalar (relleno de la migración), la mitad después (triggers).
    const insert = async (count: number): Promise<void> => {
      for (let i = 0; i < count; i++) {
        const ms = Date.UTC(2025, 11, 25) + Math.floor(rnd() * 380 * 86400_000)
        const iso = new Date(ms).toISOString()
        const row = {
          id: `m${rows.length}`,
          pId: pick(['p1', 'p2']),
          delta: pick([-3, -1, 1, 2, 5, 0]),
          type: pick(['RESTOCK', 'DECREMENT', 'RESERVE', 'ADJUST', 'RELEASE']),
          meta: pick([null, '{"reason":"SALE_REFUND"}', '{"initial":true}', '{"bypassed":true}', 'no-json', '{"reason":"opening-balance"}']),
          createdAt: rnd() < 0.02 ? null : rnd() < 0.5 ? iso : `${iso.slice(0, 10)} ${iso.slice(11, 23)} +00:00`
        }

        rows.push(row)
        await db.query(`INSERT INTO "${T}.stock_history" ("id","pId","delta","type","meta","createdAt") VALUES (:id,:pId,:delta,:type,:meta,:createdAt)`, { replacements: row })
      }
    }

    await insert(600)
    await db.transaction(async transaction => {
      await installKardexRollup({ ...port(db), exec: async (sql, params = {}) => { await db.query(sql, { replacements: params, transaction }) }, query: async (sql, params = {}) => await db.query(sql, { type: QueryTypes.SELECT, replacements: params, transaction }) as never[] })
    })
    await insert(600)
    // Modificación y borrado de movimientos existentes.
    await db.query(`UPDATE "${T}.stock_history" SET "delta" = "delta" + 4, "type" = 'RESTOCK', "meta" = '{"reason":"SALE_REFUND"}' WHERE "id" IN ('m3','m700')`)
    await db.query(`DELETE FROM "${T}.stock_history" WHERE "id" IN ('m5','m900')`)
  })
  afterAll(async () => { await db.close() })

  const live = async (pId: string, year: number, zone: string) => {
    const all = await db.query(`SELECT "id", "pId", "type", "delta", "meta", "createdAt" FROM "${T}.stock_history" WHERE "pId" = :pId`, { type: QueryTypes.SELECT, replacements: { pId } }) as never[]
    const movements = all.map(row => describeStockMovement(row)).filter((m): m is StockMovementView => m !== null && m.createdAt !== 'null' && m.createdAt !== '')

    return aggregateMovementsByMonth(movements, year, zone)
  }

  it.each([
    ['p1', 2026, 'America/Bogota'], ['p2', 2026, 'America/Bogota'], ['p1', 2026, 'America/New_York'],
    ['p2', 2026, 'Asia/Kathmandu'], ['p1', 2025, 'Europe/Madrid']
  ])('%s %s %s: igual al cálculo anterior', async (pId, year, zone) => {
    expect(await kardexMonths(port(db), pId as string, year as number, zone as string)).toEqual(await live(pId as string, year as number, zone as string))
  })

  it('el acumulado coincide con el kardex tras inserciones, cambios y borrados', async () => {
    expect(await compareKardexRollup(port(db))).toEqual([])
  })

  it('el saldo por producto (conciliación de stock) incluye los movimientos sin fecha', async () => {
    expect(rows.some(r => r.createdAt === null)).toBe(true)
    const live = await db.query(`SELECT "pId", SUM("delta") AS "kardex" FROM "${T}.stock_history" GROUP BY "pId" ORDER BY "pId"`, { type: QueryTypes.SELECT })
    const fromRollup = await db.query(`SELECT b."pId", b."kardex" FROM (${kardexBalanceSql(port(db).table)}) b ORDER BY "pId"`, { type: QueryTypes.SELECT })

    expect(fromRollup).toEqual(live)
  })
})
