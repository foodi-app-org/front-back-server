/** @jest-environment node */
import type { QueryInterface } from 'sequelize'

import { inspectCashSchema } from '../cash-schema-health'
import { up } from './20261201150000-sale-payment-one-collection-per-method'

const logDanger = jest.fn()

jest.mock('@shared/utils/logger.utils', () => ({ ...jest.requireActual('@shared/utils/logger.utils'), LogDanger: (...args: unknown[]) => logDanger(...args) }))
beforeEach(() => { logDanger.mockClear() })

/**
 * H12 — rama Postgres sin harness: QueryInterface simulado que registra el SQL emitido.
 * `validity` es la secuencia de respuestas de pg_index.indisvalid (null = índice inexistente).
 */
const INDEX = 'sale_payments_one_collection_per_method'
const SCHEMA = 'tenant_pg_h12'

function postgres (validity: Array<boolean | null>, duplicates: unknown[] = []) {
  const sql: string[] = []
  const query = jest.fn(async (text: string) => {
    sql.push(text.replace(/\s+/g, ' ').trim())
    if (text.includes('pg_tables')) return [{ name: 'sale_payments' }]
    if (text.includes('indisvalid')) { const v = validity.shift()

 return v == null ? [] : [{ name: INDEX, valid: v }] }
    if (text.includes('HAVING COUNT(*) > 1')) return duplicates

    return []
  })
  const pinned = { query: async (text: string) => /^(SET|RESET) /.test(text) ? [] : await query(text) }
  const connectionManager = { getConnection: async () => pinned, releaseConnection: () => undefined }

  return { sql, qi: { sequelize: { getDialect: () => 'postgres', query, connectionManager } } as unknown as QueryInterface }
}
const step = (sql: string[]) => sql.map(s =>
  /^DROP INDEX CONCURRENTLY IF EXISTS "tenant_pg_h12"."sale_payments_one_collection_per_method"$/.test(s) ? 'DROP'
    : s.startsWith('CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "sale_payments_one_collection_per_method"') ? 'CREATE'
      : s.includes('indisvalid') ? 'VALIDITY' : s.includes('HAVING COUNT(*) > 1') ? 'DUPLICATES' : s.includes('pg_tables') ? 'TABLE' : s)

describe('migración UNIQUE de cobro por medio — Postgres (H12)', () => {
  it('índice INVALID previo → DROP CONCURRENTLY, pre-chequeo, CREATE CONCURRENTLY y verificación', async () => {
    const { sql, qi } = postgres([false, null, true])

    await up(qi, SCHEMA)
    expect(step(sql)).toEqual(['TABLE', 'VALIDITY', 'DROP', 'VALIDITY', 'DUPLICATES', 'CREATE', 'VALIDITY'])
  })

  it('sin índice previo → no borra nada; crea y verifica', async () => {
    const { sql, qi } = postgres([null, null, true])

    await up(qi, SCHEMA)
    expect(step(sql)).toEqual(['TABLE', 'VALIDITY', 'VALIDITY', 'DUPLICATES', 'CREATE', 'VALIDITY'])
  })

  it('H1: si tras el CREATE sigue INVALID → lo borra, LogDanger y termina OK (no aborta el tenant)', async () => {
    const { sql, qi } = postgres([null, null, false])

    await expect(up(qi, SCHEMA)).resolves.toBeUndefined()
    expect(step(sql).slice(-2)).toEqual(['DROP', 'DUPLICATES'])
    expect(logDanger).toHaveBeenCalledWith(expect.stringContaining('CASH_DUPLICATE_COLLECTIONS'))
  })

  it('H1: duplicados tras borrar un INVALID → LogDanger CASH_DUPLICATE_COLLECTIONS sin CREATE y sin abortar', async () => {
    const { sql, qi } = postgres([false, null], [{ saleId: 's1', payId: 'p1', n: 2 }])

    await expect(up(qi, SCHEMA)).resolves.toBeUndefined()
    expect(logDanger).toHaveBeenCalledWith(expect.stringContaining('CASH_DUPLICATE_COLLECTIONS: tenant_pg_h12.sale_payments tiene 1 duplicado(s)'))
    expect(logDanger).toHaveBeenCalledWith(expect.stringContaining('(s1, p1) x2'))
    expect(step(sql)).not.toContain('CREATE')
  })

  it('health check: un índice INVALID cuenta como faltante en Postgres', async () => {
    const tx = {
      exec: jest.fn(),
      query: jest.fn(async (text: string) => text.includes('pg_indexes')
        ? [{ name: INDEX, definition: `CREATE UNIQUE INDEX ${INDEX} ON x ("saleId","payId") WHERE ...` }]
        : text.includes('indisvalid') ? [{ name: INDEX, valid: false }, { name: 'otro_indice', valid: false }] : [])
    }
    const status = await inspectCashSchema(tx as never, 'postgres', SCHEMA)

    expect(status.missingIndexes).toContain(`${INDEX} (INVALID)`)
    expect(status.missingIndexes).not.toContain('otro_indice (INVALID)')
    expect(status.ready).toBe(false)
  })
})
