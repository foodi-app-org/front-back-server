/** @jest-environment node */
import { type QueryInterface,QueryTypes, Sequelize } from 'sequelize'
import { memoryStorage, Umzug } from 'umzug'
import { checkUniqueIndexes, warnMissingUniqueIndexes } from '@shared/infrastructure/db/sequelize/migrations/unique-index-check'

import { repairFailed, repairUniqueIndexes } from '../repair-unique-indexes'
import * as freeze from './20261201165000-freeze-tax-family'
import { PCODEREF_UNIQUE_INDEX, up } from './20261201170000-orders-statuses-pcoderef-unique-enforced'
import * as fk from './20261201171000-sale-tax-lines-fk-restrict'

const logDanger = jest.fn()

jest.mock('@shared/utils/logger.utils', () => ({ ...jest.requireActual('@shared/utils/logger.utils'), LogDanger: (...args: unknown[]) => logDanger(...args) }))

const T = 'tenant_dirty'
let db: Sequelize
const count = async (schema: string): Promise<number> =>
  Number((await db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM "${schema}.orders_statuses"`, { type: QueryTypes.SELECT }))[0].n)
const uniqueOnPCodeRef = async (schema: string): Promise<boolean> =>
  (await db.getQueryInterface().showIndex({ tableName: 'orders_statuses', schema }) as Array<{ unique: boolean, fields: Array<{ attribute: string }> }>)
    .some(ix => ix.unique && ix.fields.map(f => f.attribute).join(',') === 'pCodeRef')

beforeEach(async () => {
  logDanger.mockClear()
  db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
  for (const schema of [T, 'tenant_clean']) {
    await db.query(`CREATE TABLE "${schema}.orders_statuses" ("stPId" TEXT PRIMARY KEY, "pCodeRef" TEXT)`)
  }
  await db.query(`INSERT INTO "${T}.orders_statuses" VALUES ('s1','REF-A'),('s2','REF-A'),('s3','REF-B'),('s4','REF-B'),('s5','REF-B'),('s6','REF-C'),('s7',NULL),('s8',NULL)`)
  await db.query('INSERT INTO "tenant_clean.orders_statuses" VALUES (\'s1\',\'REF-A\'),(\'s2\',NULL),(\'s3\',NULL)')
})
afterEach(async () => { await db.close() })

describe('R9.04 UNIQUE pCodeRef — SQLite real', () => {
  it('H1: tenant con duplicados → NO aborta: LogDanger con la lista, sin índice y sin borrar filas', async () => {
    await expect(up(db.getQueryInterface(), T)).resolves.toBeUndefined()
    expect(logDanger).toHaveBeenCalledWith(expect.stringContaining('SALE_DUPLICATE_PCODEREF: tenant_dirty.orders_statuses tiene 2 duplicado(s); índice uq_orders_statuses_pcoderef NO creado'))
    expect(logDanger).toHaveBeenCalledWith(expect.stringContaining('REF-A x2; REF-B x3'))
    expect(await count(T)).toBe(8)
    expect(await uniqueOnPCodeRef(T)).toBe(false)
  })

  it('H1/H6: con duplicados y 55P03 en 171000 el tenant sigue: 165000 (columnas) aplicada y la venta inserta', async () => {
    await db.query(`CREATE TABLE "${T}.sale_tax_lines" ("id" TEXT PRIMARY KEY, "saleId" TEXT, "taxCode" TEXT)`)
    await db.query(`CREATE TABLE "${T}.product_models_sold" ("pId" TEXT, "pCodeRef" TEXT)`)
    // 171000 contra un Postgres simulado cuyo ADD CONSTRAINT vence lock_timeout (55P03).
    const lockTimeout = Object.assign(new Error('canceling statement due to lock timeout'), { parent: { code: '55P03' } })
    const pgQuery = jest.fn(async (text: string) => {
      if (text.includes('pg_tables')) return [{ name: 'sale_tax_lines' }, { name: 'orders_statuses' }]
      if (text.startsWith('ALTER TABLE')) throw lockTimeout

      return []
    })
    const pgQi = { sequelize: { getDialect: () => 'postgres', query: pgQuery, transaction: async (fn: (t: unknown) => Promise<void>) => { await fn({}) } } } as unknown as QueryInterface
    const umzug = new Umzug<QueryInterface>({
      migrations: [
        { name: '20261201165000', up: async ({ context }) => { await freeze.up(context, T) } },
        { name: '20261201170000', up: async ({ context }) => { await up(context, T) } },
        { name: '20261201171000', up: async () => { await fk.up(pgQi, T) } },
        { name: '20261201180000-siguiente', up: async () => undefined }
      ],
      context: db.getQueryInterface(),
      storage: memoryStorage(),
      logger: undefined
    })

    await umzug.up()
    expect((await umzug.executed()).map(m => m.name)).toEqual(['20261201165000', '20261201170000', '20261201171000', '20261201180000-siguiente'])
    expect(pgQuery).toHaveBeenCalledWith(expect.stringContaining('ADD CONSTRAINT'), expect.anything())
    expect(logDanger).toHaveBeenCalledWith(expect.stringContaining('sale_tax_lines_sale_fk pendiente en tenant_dirty: canceling statement due to lock timeout'))
    await db.query(`INSERT INTO "${T}.orders_statuses" VALUES ('s9','REF-NEW')`)
    await db.query(`INSERT INTO "${T}.sale_tax_lines" ("id","saleId","taxCode","family","dianCode") VALUES ('l1','s9','IVA_19','IVA','01')`)
    await db.query(`INSERT INTO "${T}.product_models_sold" ("pId","pCodeRef","taxFamily","taxDianCode") VALUES ('p1','REF-NEW','IVA','01')`)
  })

  it('H8: repair sobre un schema inexistente falla (no termina OK con NO_TABLE); NO_TABLE cuenta como fallo', async () => {
    await expect(repairUniqueIndexes(db, 'tenant_typo')).rejects.toThrow('SCHEMA_NOT_FOUND: tenant_typo')
    const report = await repairUniqueIndexes(db, 'tenant_clean')

    expect(report.collections).toEqual({ status: 'NO_TABLE', duplicates: [] })
    expect(repairFailed(report)).toBe(true)
  })

  it('H9: check sin escribir: MISSING con duplicados en el tenant sucio y LogDanger en el arranque', async () => {
    expect(await checkUniqueIndexes(db, T)).toEqual([{ index: PCODEREF_UNIQUE_INDEX, table: 'orders_statuses', duplicates: ['REF-A x2', 'REF-B x3'] }])
    expect(await uniqueOnPCodeRef(T)).toBe(false)
    await warnMissingUniqueIndexes(T, db)
    expect(logDanger).toHaveBeenCalledWith(expect.stringContaining('UNIQUE_INDEX_MISSING: tenant_dirty.orders_statuses sin uq_orders_statuses_pcoderef válido (duplicados: REF-A x2; REF-B x3)'))
    await up(db.getQueryInterface(), 'tenant_clean')
    expect(await checkUniqueIndexes(db, 'tenant_clean')).toEqual([])
  })

  it('repair: con duplicados reporta el error con la lista; tras re-referenciar crea el UNIQUE (idempotente)', async () => {
    const dirty = await repairUniqueIndexes(db, T)

    expect(dirty.pCodeRef).toEqual({ error: expect.stringContaining('REF-A x2; REF-B x3') })
    expect(await uniqueOnPCodeRef(T)).toBe(false)
    await db.query(`UPDATE "${T}.orders_statuses" SET "pCodeRef" = "pCodeRef" || '-' || "stPId" WHERE "stPId" IN ('s2','s4','s5')`)
    expect((await repairUniqueIndexes(db, T)).pCodeRef).toEqual({ status: 'CREATED', duplicates: [] })
    expect((await repairUniqueIndexes(db, T)).pCodeRef).toEqual({ status: 'PRESENT', duplicates: [] })
    expect(await uniqueOnPCodeRef(T)).toBe(true)
    await expect(repairUniqueIndexes(db, 'Tenant"; DROP')).rejects.toThrow('SCHEMA_INVALID')
  })

  it('tenant limpio → crea el UNIQUE (varios NULL permitidos), idempotente, y rechaza un duplicado', async () => {
    await up(db.getQueryInterface(), 'tenant_clean')
    await up(db.getQueryInterface(), 'tenant_clean')
    expect(await uniqueOnPCodeRef('tenant_clean')).toBe(true)
    await expect(db.query('INSERT INTO "tenant_clean.orders_statuses" VALUES (\'s9\',\'REF-A\')')).rejects.toThrow(/Validation error|UNIQUE/i)
  })

  it('tabla inexistente o schema public → no hace nada', async () => {
    await expect(up(db.getQueryInterface(), 'tenant_none')).resolves.toBeUndefined()
    await expect(up(db.getQueryInterface(), 'public')).resolves.toBeUndefined()
  })
})

describe('R9.04 UNIQUE pCodeRef — Postgres (QueryInterface simulado)', () => {
  const pg = (validity: Array<boolean | null>, duplicates: unknown[] = [], indexes: unknown[] = [], failCreate: boolean | string = false) => {
    const sql: string[] = []
    const query = jest.fn(async (text: string) => {
      sql.push(text.replace(/\s+/g, ' ').trim())
      if (text.includes('pg_tables')) return [{ name: 'orders_statuses' }]
      if (text.includes('indisvalid')) { const v = validity.shift()

 return v == null ? [] : [{ name: PCODEREF_UNIQUE_INDEX, valid: v }] }
      if (text.includes('HAVING COUNT(*) > 1')) return duplicates

      return []
    })
    const showIndex = jest.fn(async () => indexes)
    // H7: CREATE/DROP CONCURRENTLY van por una conexión fijada con lock_timeout/statement_timeout de sesión.
    const session: string[] = []
    const pinned = { query: async (text: string) => { if (/^(SET|RESET) /.test(text)) { session.push(text)

 return [] } if (failCreate && text.startsWith('CREATE')) { sql.push('CREATE-FAILED'); throw Object.assign(new Error(failCreate === true ? 'could not create unique index' : 'permission denied for schema t'), { code: failCreate === true ? '23505' : failCreate }) }

 return await query(text) } }
    const connectionManager = { getConnection: jest.fn(async () => pinned), releaseConnection: jest.fn() }
    const sequelize = { getDialect: () => 'postgres', query, getQueryInterface: () => ({ showIndex }), connectionManager }
    const qi = { sequelize, showIndex } as unknown as QueryInterface
    const steps = () => sql.map(s => s === 'CREATE-FAILED' ? s : s.startsWith('DROP INDEX CONCURRENTLY') ? 'DROP'
      : s.startsWith(`CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "${PCODEREF_UNIQUE_INDEX}" ON "t"."orders_statuses"`) ? 'CREATE'
        : s.includes('indisvalid') ? 'VALIDITY' : s.includes('HAVING') ? 'DUPLICATES' : 'TABLE')

    return { qi, steps, session, connectionManager }
  }
  const legacyIndex = [{ name: PCODEREF_UNIQUE_INDEX, unique: true, fields: [{ attribute: 'pCodeRef' }] }]

  it('índice INVALID previo → DROP CONCURRENTLY, pre-chequeo, CREATE CONCURRENTLY y verificación', async () => {
    const { qi, steps } = pg([false, null, true], [], legacyIndex)

    await up(qi, 't')
    expect(steps()).toEqual(['TABLE', 'VALIDITY', 'DROP', 'VALIDITY', 'DUPLICATES', 'CREATE', 'VALIDITY'])
  })

  it('UNIQUE válido existente → no hace nada más', async () => {
    const { qi, steps } = pg([true, true], [], legacyIndex)

    await up(qi, 't')
    expect(steps()).toEqual(['TABLE', 'VALIDITY', 'VALIDITY'])
  })

  it('H1: duplicados → LogDanger sin CREATE y sin abortar', async () => {
    const { qi, steps } = pg([null, null], [{ pCodeRef: 'REF-A', n: '2' }])

    await expect(up(qi, 't')).resolves.toBeUndefined()
    expect(logDanger).toHaveBeenCalledWith(expect.stringContaining('SALE_DUPLICATE_PCODEREF: t.orders_statuses tiene 1 duplicado(s)'))
    expect(steps()).not.toContain('CREATE')
  })

  it('H7: CREATE CONCURRENTLY que falla (duplicado en carrera) → DROP del INVALID, LogDanger y sin abortar; timeouts de sesión', async () => {
    const { qi, steps, session, connectionManager } = pg([null, null], [], [], true)

    await expect(up(qi, 't')).resolves.toBeUndefined()
    expect(steps().slice(-3)).toEqual(['CREATE-FAILED', 'DROP', 'DUPLICATES'])
    expect(logDanger).toHaveBeenCalledWith(expect.stringContaining('could not create unique index'))
    expect(session).toEqual(['SET lock_timeout = \'5s\'', 'SET statement_timeout = \'60s\'', 'RESET lock_timeout', 'RESET statement_timeout',
      'SET lock_timeout = \'5s\'', 'SET statement_timeout = \'60s\'', 'RESET lock_timeout', 'RESET statement_timeout'])
    expect(connectionManager.releaseConnection).toHaveBeenCalledTimes(2)
  })

  it('N29: un error NO esperado (42501 permission denied) se relanza: umzug no registra la migración', async () => {
    const { qi } = pg([null, null], [], [], '42501')

    await expect(up(qi, 't')).rejects.toThrow('permission denied for schema t')
    expect(logDanger).not.toHaveBeenCalled()
  })

  it('N29: 171000 relanza un error inesperado y tolera 55P03/23503', async () => {
    const fake = (error: unknown) => ({ sequelize: { getDialect: () => 'postgres', transaction: async (fn: (t: unknown) => Promise<void>) => { await fn({}) },
      query: async (text: string) => { if (text.includes('pg_tables')) return [{ name: 'sale_tax_lines' }, { name: 'orders_statuses' }]; if (text.startsWith('ALTER')) throw error

 return [] } } }) as unknown as QueryInterface

    await expect(fk.up(fake(Object.assign(new Error('syntax error at or near'), { parent: { code: '42601' } })), 't')).rejects.toThrow('syntax error')
    await expect(fk.up(fake(Object.assign(new Error('violates foreign key'), { parent: { code: '23503' } })), 't')).resolves.toBeUndefined()
    await expect(fk.up(fake(new Error('UNSUPPORTED_DIALECT: x')), 't')).rejects.toThrow('UNSUPPORTED_DIALECT')
  })

  it('H1: tras CREATE sigue INVALID (duplicado en carrera) → lo borra, LogDanger, sin abortar', async () => {
    const { qi, steps } = pg([null, null, false])

    await expect(up(qi, 't')).resolves.toBeUndefined()
    expect(steps().slice(-3)).toEqual(['VALIDITY', 'DROP', 'DUPLICATES'])
    expect(logDanger).toHaveBeenCalledWith(expect.stringContaining('índice INVALID tras CREATE INDEX CONCURRENTLY'))
  })
})
