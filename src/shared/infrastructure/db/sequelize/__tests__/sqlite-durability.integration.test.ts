/** @jest-environment node */
import { createTenantSandbox } from '../../../../../modules/cash_management/__tests__/support/tenant-sandbox'

/**
 * Toda conexión que entrega `connect()` —la de consultas sueltas y cada una de transacción, nueva o
 * reutilizada— sincroniza el WAL en cada commit (synchronous=FULL), usa WAL y exige claves foráneas.
 */
const STORE = 'store-durability-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-durability' })

jest.setTimeout(180_000)

type RawConnection = { get: (sql: string, cb: (error: Error | null, row?: Record<string, unknown>) => void) => void }
const pragma = (connection: unknown, name: string): Promise<unknown> =>
  new Promise((resolve, reject) => (connection as RawConnection).get(`PRAGMA ${name}`, (error, row) => (error ? reject(error) : resolve(Object.values(row ?? {})[0]))))

describe('durabilidad por conexión — integración SQLite', () => {
  beforeAll(() => sandbox.setup())
  afterAll(() => sandbox.teardown())

  it('las conexiones de transacción, nuevas y reutilizadas, están en FULL + WAL + claves foráneas', async () => {
    const db = sandbox.db.connect()
    const seen = new Set<unknown>()

    for (let i = 0; i < 4; i++) {
      await db.transaction(async (transaction: unknown) => {
        const connection = (transaction as { connection: unknown }).connection

        seen.add(connection)
        expect(await pragma(connection, 'synchronous')).toBe(2)
        expect(await pragma(connection, 'journal_mode')).toBe('wal')
        expect(await pragma(connection, 'foreign_keys')).toBe(1)
      })
    }
    // Dos transacciones abiertas a la vez obligan a abrir una segunda conexión física.
    const first = await db.transaction()
    const second = await db.transaction()

    for (const transaction of [first, second]) {
      const connection = (transaction as unknown as { connection: unknown }).connection

      seen.add(connection)
      expect(await pragma(connection, 'synchronous')).toBe(2)
    }
    await first.rollback()
    await second.rollback()
    expect(seen.size).toBeGreaterThanOrEqual(2)
  })

  it('la conexión de consultas sueltas también está en FULL', async () => {
    const db = sandbox.db.connect()
    const [row] = await db.query('PRAGMA synchronous') as [Array<Record<string, unknown>>, unknown]

    expect(Object.values(row[0])[0]).toBe(2)
  })

  it('solo NORMAL o EXTRA explícitos cambian el valor por defecto', () => {
    const { sqliteSynchronous } = require('@shared/infrastructure/db/sequelize/sequelize.connect') as typeof import('@shared/infrastructure/db/sequelize/sequelize.connect')

    expect(sqliteSynchronous(undefined)).toBe('FULL')
    expect(sqliteSynchronous('')).toBe('FULL')
    expect(sqliteSynchronous('off')).toBe('FULL')
    expect(sqliteSynchronous('normal')).toBe('NORMAL')
    expect(sqliteSynchronous('EXTRA')).toBe('EXTRA')
  })
})
