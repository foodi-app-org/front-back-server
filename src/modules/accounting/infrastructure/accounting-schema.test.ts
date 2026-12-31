/** @jest-environment node */
import { removeTenantPrefix } from '@shared/utils/tenant.utils'
import { QueryTypes, Sequelize } from 'sequelize'

import type { TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import { CONCEPTS } from '../domain/chart'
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
  it('C10: un comercio con la semilla anterior conserva sus códigos y mapeos y solo recibe lo que le falta', async () => {
    await ensure()
    const t = tx()
    const accounts = t.table('accounting_accounts')
    const mappings = t.table('accounting_mappings')

    // Simula la semilla anterior: códigos viejos, sin la cuenta ni el concepto de sobrantes, y 429553 ya ocupado.
    for (const [key, code] of [['TIPS_PAYABLE', '2380'], ['THIRD_PARTY_PAYABLE', '2335'], ['PENDING_SETTLEMENT', '1345'], ['DELIVERY_REVENUE', '4235']]) {
      await t.exec(`UPDATE ${accounts} SET "code"=:code WHERE "idStore"=:store AND "systemKey"=:key`, { store: STORE, key, code })
    }
    await t.exec(`DELETE FROM ${mappings} WHERE "idStore"=:store AND "concept"='CASH_SURPLUS'`, { store: STORE })
    await t.exec(`DELETE FROM ${accounts} WHERE "idStore"=:store AND "systemKey" IN ('CASH_SURPLUS','ASSUMED_TAXES')`, { store: STORE })
    await t.exec(`INSERT INTO ${accounts} ("id","idStore","code","name","type","normalSide","systemKey","active","createdAt","updatedAt")
      VALUES ('own-429553',:store,'429553','Ingreso propio','INCOME','CREDIT',NULL,TRUE,'2026-01-01','2026-01-01')`, { store: STORE })
    const tipsBefore = await t.query<{ accountId: string }>(`SELECT "accountId" FROM ${mappings} WHERE "idStore"=:store AND "concept"='TIPS_PAYABLE'`, { store: STORE })

    await ensure()
    const byKey = Object.fromEntries((await t.query<{ systemKey: string, code: string }>(
      `SELECT "systemKey","code" FROM ${accounts} WHERE "idStore"=:store AND "systemKey" IS NOT NULL`, { store: STORE })).map(row => [row.systemKey, row.code]))

    // Lo existente no cambia.
    expect([byKey.TIPS_PAYABLE, byKey.THIRD_PARTY_PAYABLE, byKey.PENDING_SETTLEMENT, byKey.DELIVERY_REVENUE]).toEqual(['2380', '2335', '1345', '4235'])
    expect(await t.query(`SELECT "accountId" FROM ${mappings} WHERE "idStore"=:store AND "concept"='TIPS_PAYABLE'`, { store: STORE })).toEqual(tipsBefore)
    // Lo que faltaba se crea; el código ocupado toma un subcódigo libre.
    expect(byKey.CASH_SURPLUS).toBe('42955395')
    expect(byKey.ASSUMED_TAXES).toBe('531520')
    const [surplus] = await t.query<{ systemKey: string }>(
      `SELECT a."systemKey" FROM ${mappings} m JOIN ${accounts} a ON a."id"=m."accountId" WHERE m."idStore"=:store AND m."concept"='CASH_SURPLUS'`, { store: STORE })

    expect(surplus.systemKey).toBe('CASH_SURPLUS')
    const [mapped] = await t.query<{ n: number }>(`SELECT COUNT(*) AS "n" FROM ${mappings} WHERE "idStore"=:store`, { store: STORE })

    expect(Number(mapped.n)).toBe(CONCEPTS.length)
  })

  it('F1 compras: un comercio sin los conceptos de compras los recibe sin tocar sus mapeos; la cuenta ajena no se toma', async () => {
    await ensure()
    const t = tx()
    const accounts = t.table('accounting_accounts')
    const mappings = t.table('accounting_mappings')
    const { PURCHASE_CONCEPTS } = require('../domain/chart') as typeof import('../domain/chart')

    // Comercio anterior a compras: sin conceptos ni cuentas de compras, y el dueño usó 4210 para otra cosa.
    await t.exec(`DELETE FROM ${mappings} WHERE "idStore"=:store AND "concept" IN (:concepts)`, { store: STORE, concepts: [...PURCHASE_CONCEPTS] })
    await t.exec(`DELETE FROM ${accounts} WHERE "idStore"=:store AND "systemKey" IN ('VAT_RECEIVABLE','GOODS_RECEIVED_NOT_INVOICED','FINANCIAL_INCOME')`, { store: STORE })
    await t.exec(`INSERT INTO ${accounts} ("id","idStore","code","name","type","normalSide","systemKey","active","createdAt","updatedAt")
      VALUES ('own-4210',:store,'4210','Intereses propios','INCOME','CREDIT',NULL,TRUE,'2026-01-01','2026-01-01')`, { store: STORE })
    const before = await t.query<{ concept: string, accountId: string }>(
      `SELECT "concept","accountId" FROM ${mappings} WHERE "idStore"=:store ORDER BY "concept"`, { store: STORE })

    await ensure()
    const after = await t.query<{ concept: string, accountId: string, code: string }>(
      `SELECT m."concept", m."accountId", a."code" FROM ${mappings} m JOIN ${accounts} a ON a."id"=m."accountId" WHERE m."idStore"=:store ORDER BY m."concept"`, { store: STORE })
    const byConcept = Object.fromEntries(after.map(row => [row.concept, row]))

    for (const row of before) expect(byConcept[row.concept].accountId).toBe(row.accountId)
    expect(byConcept.TAX_RECEIVABLE_VAT.code).toBe('240810')
    expect(byConcept.GOODS_RECEIVED_NOT_INVOICED.code).toBe('220510')
    expect(byConcept.FINANCIAL_INCOME.code).toBe('421095')
    expect(byConcept.FINANCIAL_INCOME.accountId).not.toBe('own-4210')
    expect(after).toHaveLength(CONCEPTS.length)
    // Ninguna cuenta registra dos conceptos (salvo los cobros no efectivo, que comparten 1345 por diseño).
    const own = after.filter(row => !row.concept.startsWith('COLLECTION_') || row.concept === 'COLLECTION_CASH')

    expect(new Set(own.map(row => row.accountId)).size).toBe(own.length)
  })

  it('C10: comercio nuevo nace con la semilla reorganizada', async () => {
    const { DEFAULT_ACCOUNTS, DEFAULT_MAPPINGS } = require('../domain/chart') as typeof import('../domain/chart')
    const code = (key: string) => DEFAULT_ACCOUNTS.find(account => account.key === key)?.code

    expect([code('TIPS_PAYABLE'), code('THIRD_PARTY_PAYABLE'), code('UNCLASSIFIED_CHARGES'), code('PENDING_SETTLEMENT'), code('DELIVERY_REVENUE'), code('CASH_SURPLUS')])
      .toEqual(['28150501', '28150502', '2895', '138095', '41359501', '429553'])
    expect(DEFAULT_MAPPINGS.CASH_SURPLUS).toBe('CASH_SURPLUS')
    // Sin códigos ni claves repetidos en la semilla.
    expect(new Set(DEFAULT_ACCOUNTS.map(account => account.code)).size).toBe(DEFAULT_ACCOUNTS.length)
    expect(new Set(DEFAULT_ACCOUNTS.map(account => account.key)).size).toBe(DEFAULT_ACCOUNTS.length)
  })
})
