/** @jest-environment node */
import { QueryTypes, Sequelize } from 'sequelize'
import type { TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import { CONCEPTS } from '../domain/chart'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'
import { ensureAccountingSchema } from './accounting-schema'

const SCHEMA = 'store_h9'
const STORE = removeTenantPrefix(SCHEMA)

describe('ensureAccountingSchema (SQLite)', () => {
  let db: Sequelize
  let n = 0
  const tx = (): TransactionPort => ({
    table: name => `"${SCHEMA}.${name}"`,
    query: async (sql, params = {}) => await db.query(sql, { replacements: params as never, type: QueryTypes.SELECT }) as never,
    exec: async (sql, params = {}) => { await db.query(sql, { replacements: params as never }) }
  })
  const ensure = () => ensureAccountingSchema(tx(), 'sqlite', SCHEMA, () => `id-${++n}`)

  beforeAll(async () => { db = new Sequelize('sqlite::memory:', { logging: false }) })
  afterAll(async () => { await db.close() })

  it('H9: 2495 ocupado por otra cuenta → INC_PAYABLE en 249595, TAX_PAYABLE_INC mapeado y el seed no se repite', async () => {
    await ensure()
    const t = tx()
    // Simula un comercio que ya tenía 2495 propia (anterior a TAX) sin la cuenta del sistema.
    await t.exec(`DELETE FROM ${t.table('accounting_mappings')} WHERE "concept"='TAX_PAYABLE_INC'`)
    await t.exec(`DELETE FROM ${t.table('accounting_accounts')} WHERE "systemKey"='INC_PAYABLE'`)
    await t.exec(`INSERT INTO ${t.table('accounting_accounts')} ("id","idStore","code","name","type","normalSide","systemKey","active","createdAt","updatedAt")
      VALUES ('own-2495',:store,'2495','Otros pasivos propios','LIABILITY','CREDIT',NULL,TRUE,'2026-01-01','2026-01-01')`, { store: STORE })

    await ensure()
    const [inc] = await t.query<{ code: string; accountId: string }>(
      `SELECT a."code", m."accountId" FROM ${t.table('accounting_mappings')} m JOIN ${t.table('accounting_accounts')} a ON a."id"=m."accountId"
       WHERE m."idStore"=:store AND m."concept"='TAX_PAYABLE_INC'`, { store: STORE })
    expect(inc.code).toBe('249595')
    const [own] = await t.query<{ systemKey: string | null }>(`SELECT "systemKey" FROM ${t.table('accounting_accounts')} WHERE "code"='2495'`)
    expect(own.systemKey).toBeNull()
    const [mapped] = await t.query<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${t.table('accounting_mappings')} WHERE "idStore"=:store`, { store: STORE })
    expect(Number(mapped.n)).toBe(CONCEPTS.length)

    // Idempotente: otra llamada no crea cuentas nuevas.
    const before = await t.query(`SELECT "id" FROM ${t.table('accounting_accounts')}`)
    await ensure()
    expect(await t.query(`SELECT "id" FROM ${t.table('accounting_accounts')}`)).toHaveLength(before.length)
  })
})
