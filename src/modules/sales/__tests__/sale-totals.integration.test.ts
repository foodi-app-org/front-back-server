/** @jest-environment node */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { SqlPort } from '@shared/infrastructure/persistence/partitioning'
import { QueryTypes, Sequelize } from 'sequelize'

import {
  compareSaleTotals, installSaleTotals, readSaleTotals, rebuildSaleTotals, reconcileSaleTotals, saleTotalsLiveSql
} from '../infrastructure/persistence/sale-totals'

/**
 * Transactional sale counters (sale-totals.ts) on real SQLite: every INSERT / UPDATE / DELETE of a
 * sale or a refund must leave the counters equal to the figures derived from the rows, to the
 * cent, including rollbacks, retries and concurrent writers. Own database (no tenant migrations):
 * only the two tables the triggers depend on.
 */
const T = 'tenant_totals'
const port = (db: Sequelize): SqlPort => ({
  dialect: 'sqlite',
  table: (name: string) => `"${T}.${name}"`,
  query: async <R = Record<string, unknown>>(sql: string, params: Record<string, unknown> = {}) =>
    await db.query(sql, { type: QueryTypes.SELECT, replacements: params }) as R[],
  exec: async (sql: string, params: Record<string, unknown> = {}) => { await db.query(sql, { replacements: params }) }
})

async function schema (db: Sequelize): Promise<void> {
  await db.query(`CREATE TABLE "${T}.sale_index" ("saleId" VARCHAR(36) NOT NULL PRIMARY KEY, "pCodeRef" VARCHAR(100) NOT NULL UNIQUE,
    "partitionKey" VARCHAR(8) NOT NULL, "saleNo" BIGINT NOT NULL, "createdAtMs" BIGINT NOT NULL, "netTotal" DECIMAL(14,2),
    "idStatus" VARCHAR(36) NOT NULL, "updatedAtMs" BIGINT NOT NULL) WITHOUT ROWID`)
  await db.query(`CREATE TABLE "${T}.sale_refunds" ("id" VARCHAR(36) NOT NULL PRIMARY KEY, "idStore" VARCHAR(36) NOT NULL,
    "saleId" VARCHAR(36) NOT NULL, "status" VARCHAR(20) NOT NULL, "amountMinor" BIGINT NOT NULL)`)
  await installSaleTotals(port(db))
}

let seq = 0
const sale = async (db: Sequelize, id: string, status: string, amounts: { gross: number, discount: number, net: number }): Promise<void> => {
  seq++
  await db.query(`INSERT INTO "${T}.sale_index" ("saleId","pCodeRef","partitionKey","saleNo","createdAtMs","idStatus","updatedAtMs","grossMinor","discountMinor","netMinor")
    VALUES (:id, :id, 'ALL', :n, 0, :status, 0, :gross, :discount, :net)`, { replacements: { id, n: seq, status, ...amounts } })
}
const refund = async (db: Sequelize, id: string, saleId: string, status: string, amountMinor: number): Promise<void> => {
  await db.query(`INSERT INTO "${T}.sale_refunds" ("id","idStore","saleId","status","amountMinor") VALUES (:id, 'store', :saleId, :status, :amountMinor)`,
    { replacements: { id, saleId, status, amountMinor } })
}
const counters = async (db: Sequelize, status: string) => {
  const [row] = await readSaleTotals(port(db), [status])

  return row ? { sales: row.sales, gross: row.grossMinor, discount: row.discountMinor, net: row.netMinor, refunded: row.refundedMinor } : null
}
const exact = async (db: Sequelize): Promise<void> => { expect(await compareSaleTotals(port(db))).toEqual([]) }

describe('Contadores transaccionales de ventas (SQLite)', () => {
  let db: Sequelize

  beforeEach(async () => {
    db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    await schema(db)
  })
  afterEach(async () => { await db.close() })

  it('venta nueva, venta en cero y descuento: suman al estado de la venta', async () => {
    await sale(db, 's1', 'DONE', { gross: 3000000, discount: 300000, net: 2700000 })
    await sale(db, 's0', 'DONE', { gross: 0, discount: 0, net: 0 })
    await sale(db, 'o1', 'OPEN', { gross: 1000, discount: 0, net: 1000 })
    expect(await counters(db, 'DONE')).toEqual({ sales: 2, gross: 3000000n, discount: 300000n, net: 2700000n, refunded: 0n })
    expect(await counters(db, 'OPEN')).toEqual({ sales: 1, gross: 1000n, discount: 0n, net: 1000n, refunded: 0n })
    await exact(db)
  })

  it('devoluciones parciales y totales: solo cuentan COMPLETED, al estado actual de la venta', async () => {
    await sale(db, 's1', 'DONE', { gross: 50000, discount: 0, net: 50000 })
    await refund(db, 'r1', 's1', 'PENDING_EXTERNAL', 20000)
    expect((await counters(db, 'DONE'))?.refunded).toBe(0n)
    await db.query(`UPDATE "${T}.sale_refunds" SET "status" = 'COMPLETED' WHERE "id" = 'r1'`)
    expect((await counters(db, 'DONE'))?.refunded).toBe(20000n)
    await refund(db, 'r2', 's1', 'COMPLETED', 30000)
    expect((await counters(db, 'DONE'))?.refunded).toBe(50000n)
    // Cambio de importe de una devolución completada, cancelación y borrado.
    await db.query(`UPDATE "${T}.sale_refunds" SET "amountMinor" = 25000 WHERE "id" = 'r2'`)
    expect((await counters(db, 'DONE'))?.refunded).toBe(45000n)
    await db.query(`UPDATE "${T}.sale_refunds" SET "status" = 'CANCELLED' WHERE "id" = 'r1'`)
    expect((await counters(db, 'DONE'))?.refunded).toBe(25000n)
    await db.query(`DELETE FROM "${T}.sale_refunds" WHERE "id" = 'r2'`)
    expect((await counters(db, 'DONE'))?.refunded).toBe(0n)
    // Una devolución de una venta que no existe no altera nada (igual que el cálculo en vivo).
    await refund(db, 'r3', 'ghost', 'COMPLETED', 999)
    await exact(db)
  })

  it('anulación (cambio de estado): la venta y sus devoluciones pasan al nuevo estado', async () => {
    await sale(db, 's1', 'DONE', { gross: 40000, discount: 4000, net: 36000 })
    await sale(db, 's2', 'DONE', { gross: 10000, discount: 0, net: 10000 })
    await refund(db, 'r1', 's1', 'COMPLETED', 12000)
    await db.query(`UPDATE "${T}.sale_index" SET "idStatus" = 'CANCELLED' WHERE "saleId" = 's1'`)
    expect(await counters(db, 'DONE')).toEqual({ sales: 1, gross: 10000n, discount: 0n, net: 10000n, refunded: 0n })
    expect(await counters(db, 'CANCELLED')).toEqual({ sales: 1, gross: 40000n, discount: 4000n, net: 36000n, refunded: 12000n })
    await exact(db)
  })

  it('modificación de importes sin cambiar de estado y actualización sin cambios', async () => {
    await sale(db, 's1', 'DONE', { gross: 40000, discount: 0, net: 40000 })
    await db.query(`UPDATE "${T}.sale_index" SET "discountMinor" = 5000, "netMinor" = 35000 WHERE "saleId" = 's1'`)
    expect(await counters(db, 'DONE')).toEqual({ sales: 1, gross: 40000n, discount: 5000n, net: 35000n, refunded: 0n })
    await db.query(`UPDATE "${T}.sale_index" SET "grossMinor" = "grossMinor", "updatedAtMs" = 5 WHERE "saleId" = 's1'`)
    expect(await counters(db, 'DONE')).toEqual({ sales: 1, gross: 40000n, discount: 5000n, net: 35000n, refunded: 0n })
    await exact(db)
  })

  it('borrado de una venta: resta la venta y sus devoluciones completadas', async () => {
    await sale(db, 's1', 'DONE', { gross: 40000, discount: 0, net: 40000 })
    await refund(db, 'r1', 's1', 'COMPLETED', 1000)
    await db.query(`DELETE FROM "${T}.sale_index" WHERE "saleId" = 's1'`)
    expect(await counters(db, 'DONE')).toEqual({ sales: 0, gross: 0n, discount: 0n, net: 0n, refunded: 0n })
    await exact(db)
  })

  it('reintento y rollback: una venta repetida o una transacción fallida no cuentan', async () => {
    await sale(db, 's1', 'DONE', { gross: 40000, discount: 0, net: 40000 })
    await expect(sale(db, 's1', 'DONE', { gross: 40000, discount: 0, net: 40000 })).rejects.toThrow()
    await expect(db.transaction(async transaction => {
      await db.query(`INSERT INTO "${T}.sale_index" ("saleId","pCodeRef","partitionKey","saleNo","createdAtMs","idStatus","updatedAtMs","grossMinor","discountMinor","netMinor")
        VALUES ('s2','s2','ALL',99,0,'DONE',0,7000,0,7000)`, { transaction })
      await db.query(`INSERT INTO "${T}.sale_refunds" ("id","idStore","saleId","status","amountMinor") VALUES ('r9','store','s1','COMPLETED',500)`, { transaction })
      throw new Error('fallo a mitad de la venta')
    })).rejects.toThrow('fallo a mitad de la venta')
    expect(await counters(db, 'DONE')).toEqual({ sales: 1, gross: 40000n, discount: 0n, net: 40000n, refunded: 0n })
    await exact(db)
  })

  it('la conciliación corrige la deriva con una transacción corta aunque entren ventas entre la comparación y la corrección', async () => {
    await sale(db, 's1', 'DONE', { gross: 40000, discount: 0, net: 40000 })
    await db.query(`UPDATE "${T}.sale_totals" SET "netMinor" = "netMinor" - 333, "sales" = "sales" + 2 WHERE "idStatus" = 'DONE'`)
    // Un lector que, justo después de medir la diferencia, deja pasar otra venta y una devolución.
    const original = db.query.bind(db)
    let interleaved = false
    const reader = Object.create(db) as Sequelize

    reader.query = (async (sql: unknown, options?: unknown) => {
      const result = await original(sql as string, options as never)

      if (!interleaved && String(sql).includes('WITH e AS')) {
        interleaved = true
        await sale(db, 's2', 'DONE', { gross: 9000, discount: 500, net: 8500 })
        await refund(db, 'r1', 's1', 'COMPLETED', 1200)
      }

      return result
    }) as Sequelize['query']
    const result = await reconcileSaleTotals(db, 'totals', reader)

    expect(interleaved).toBe(true)
    expect(result).toMatchObject({ repaired: true })
    expect(result?.differences.map(d => d.column).sort()).toEqual(['netMinor', 'sales'])
    await exact(db)
    expect(await counters(db, 'DONE')).toEqual({ sales: 2, gross: 49000n, discount: 500n, net: 48500n, refunded: 1200n })
    expect(await reconcileSaleTotals(db, 'totals')).toMatchObject({ differences: [], repaired: false })
  })

  it('la reconstrucción coincide con lo acumulado y detecta un contador alterado', async () => {
    for (let i = 0; i < 50; i++) await sale(db, `s${i}`, i % 7 === 0 ? 'CANCELLED' : 'DONE', { gross: 1000 + i, discount: i, net: 1000 })
    await refund(db, 'r1', 's3', 'COMPLETED', 400)
    const before = await readSaleTotals(port(db), ['DONE', 'CANCELLED'])

    await db.query(`UPDATE "${T}.sale_totals" SET "grossMinor" = "grossMinor" + 1 WHERE "idStatus" = 'DONE'`)
    expect(await compareSaleTotals(port(db))).toEqual([{ idStatus: 'DONE', column: 'grossMinor', counter: expect.any(String), expected: expect.any(String) }])
    await rebuildSaleTotals(port(db))
    expect(await readSaleTotals(port(db), ['DONE', 'CANCELLED'])).toEqual(before)
    await exact(db)
  })
})

describe('Contadores con escritores concurrentes (archivo SQLite, dos conexiones)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sale-totals-'))

  afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

  it('ventas, devoluciones y anulaciones intercaladas desde dos conexiones quedan exactas', async () => {
    const storage = join(dir, 'concurrent.sqlite')
    const open = (): Sequelize => new Sequelize({ dialect: 'sqlite', storage, logging: false, retry: { max: 50 } })
    const a = open(); const b = open()

    await a.query('PRAGMA journal_mode = WAL')
    for (const db of [a, b]) await db.query('PRAGMA busy_timeout = 5000')
    await schema(a)
    const work = async (db: Sequelize, tag: string): Promise<void> => {
      for (let i = 0; i < 60; i++) {
        await db.transaction(async transaction => {
          await db.query(`INSERT INTO "${T}.sale_index" ("saleId","pCodeRef","partitionKey","saleNo","createdAtMs","idStatus","updatedAtMs","grossMinor","discountMinor","netMinor")
            VALUES (:id, :id, 'ALL', :n, 0, 'DONE', 0, :g, :d, :net)`, { transaction, replacements: { id: `${tag}${i}`, n: i, g: 10000 + i, d: i % 3, net: 10000 + i - (i % 3) } })
          if (i % 4 === 0) await db.query(`INSERT INTO "${T}.sale_refunds" ("id","idStore","saleId","status","amountMinor") VALUES (:id,'store',:sale,'COMPLETED',:amt)`,
            { transaction, replacements: { id: `r${tag}${i}`, sale: `${tag}${i}`, amt: 100 + i } })
          if (i % 5 === 0) await db.query(`UPDATE "${T}.sale_index" SET "idStatus" = 'CANCELLED' WHERE "saleId" = :id`, { transaction, replacements: { id: `${tag}${i}` } })
        })
      }
    }

    await Promise.all([work(a, 'a'), work(b, 'b')])
    expect(await compareSaleTotals(port(a))).toEqual([])
    const live = await port(a).query<{ sales: number }>(`SELECT SUM("sales") AS "sales" FROM (${saleTotalsLiveSql(`"${T}.sale_index"`, `"${T}.sale_refunds"`)})`)

    expect(Number(live[0].sales)).toBe(120)
    await a.close(); await b.close()
  })
})
