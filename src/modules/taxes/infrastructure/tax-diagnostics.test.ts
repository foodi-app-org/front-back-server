/** @jest-environment node */
import { QueryTypes, Sequelize } from 'sequelize'

import { runTaxDiagnostics, withReadOnly } from './tax-diagnostics'

const T = 'tenant_diag'
const S = 'store1'
let db: Sequelize

const snapshot = async (): Promise<Record<string, number>> => {
  const tables = await db.query<{ name: string }>('SELECT name FROM sqlite_master WHERE type = \'table\' ORDER BY name', { type: QueryTypes.SELECT })
  const out: Record<string, number> = { __tables: tables.length }
  for (const { name } of tables) {
    out[name] = Number((await db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM "${name}"`, { type: QueryTypes.SELECT }))[0].n)
  }
  return out
}

beforeAll(async () => {
  db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
  const ddl = [
    'CREATE TABLE "public.app_configurations" ("id" TEXT, "scope" TEXT, "ownerId" TEXT, "componentName" TEXT, "key" TEXT, "value" TEXT)',
    `CREATE TABLE "${T}.store_legal_profiles" ("idStore" TEXT, "personType" TEXT, "taxRegime" TEXT)`,
    `CREATE TABLE "${T}.product_models" ("pId" TEXT, "pName" TEXT, "idStore" TEXT, "pState" INTEGER, "taxCode" TEXT, "vat" REAL, "manageStock" INTEGER, "stock" REAL)`,
    `CREATE TABLE "${T}.stock_history" ("id" TEXT, "pId" TEXT, "delta" REAL)`,
    `CREATE TABLE "${T}.orders_statuses" ("stPId" TEXT, "idStore" TEXT, "pCodeRef" TEXT, "taxEngineVersion" INTEGER)`,
    `CREATE TABLE "${T}.accounting_accounts" ("id" TEXT, "code" TEXT)`,
    `CREATE TABLE "${T}.journal_entry_lines" ("id" TEXT, "idStore" TEXT, "accountId" TEXT, "debitMinor" INTEGER, "creditMinor" INTEGER)`,
    `CREATE TABLE "${T}.sale_payments" ("id" TEXT, "saleId" TEXT, "payId" TEXT, "direction" TEXT, "status" TEXT)`
  ]
  for (const sql of ddl) await db.query(sql)
  const data = [
    `INSERT INTO "public.app_configurations" VALUES ('c1','STORE','${S}','StoreSettings','taxEnabled','true'),('c2','STORE','${S}','StoreSettings','taxDefaultCode','"IVA_19"')`,
    `INSERT INTO "${T}.store_legal_profiles" VALUES ('${S}','JURIDICA','NO_RESPONSABLE_IVA')`,
    `INSERT INTO "${T}.product_models" VALUES ('p1','A','${S}',1,NULL,19,1,5),('p2','B','${S}',1,'IVA_19',0,1,3),('p3','C','${S}',1,'',0,0,0),('p4','D','${S}',-1,NULL,19,1,0)`,
    `INSERT INTO "${T}.stock_history" VALUES ('h1','p1',5),('h2','p2',1)`,
    `INSERT INTO "${T}.orders_statuses" VALUES ('s1','${S}','R1',1),('s2','${S}','R1',NULL),('s3','${S}','R2',NULL)`,
    `INSERT INTO "${T}.accounting_accounts" VALUES ('a1','1345'),('a2','1105')`,
    `INSERT INTO "${T}.journal_entry_lines" VALUES ('l1','${S}','a1',9007199254740993,0),('l2','${S}','a1',0,3),('l3','${S}','a2',500,0)`,
    `INSERT INTO "${T}.sale_payments" VALUES ('y1','s1','cash','COLLECTION','CONFIRMED'),('y2','s1','cash','COLLECTION','CONFIRMED'),('y3','s1','card','COLLECTION','CONFIRMED')`
  ]
  for (const sql of data) await db.query(sql)
})
afterAll(async () => { await db.close() })

describe('R10.01 diagnóstico fiscal por tenant (SQLite real)', () => {
  it('reporta cada hallazgo y no escribe (conteo de filas y tablas antes = después)', async () => {
    const before = await snapshot()
    const report = await runTaxDiagnostics(db, { schema: T, idStore: S })
    expect(await snapshot()).toEqual(before)
    const by = Object.fromEntries(report.checks.map(c => [c.key, c]))
    expect(by.taxProfile.detail).toEqual({ settings: { taxEnabled: true, taxDefaultCode: 'IVA_19' }, legal: { personType: 'JURIDICA', taxRegime: 'NO_RESPONSABLE_IVA' } })
    expect(by.juridicaNoResponsable).toMatchObject({ status: 'WARN', count: 1 })
    expect(by.unclassifiedProducts).toMatchObject({ status: 'WARN', count: 2, detail: [{ pId: 'p1', pName: 'A' }, { pId: 'p3', pName: 'C' }] })
    expect(by.legacyVat).toMatchObject({ count: 1, detail: [{ pId: 'p1', pName: 'A', vat: '19' }] })
    expect(by.duplicatePCodeRef).toMatchObject({ count: 1, detail: [{ pCodeRef: 'R1', n: 2 }] })
    expect(by.stockKardexMismatch).toMatchObject({ count: 1, detail: [expect.objectContaining({ pId: 'p2', stock: 3, kardex: 1, difference: 2 })] })
    // Saldo exacto en unidades menores (> 2^53): sin float.
    expect(by.pendingSettlement1345).toMatchObject({ status: 'WARN', detail: { balanceMinor: '9007199254740990' } })
    expect(by.salesWithoutTaxEngineVersion).toMatchObject({ status: 'OK', count: 2 })
    expect(by.duplicateCollections).toMatchObject({ count: 1, detail: [{ saleId: 's1', payId: 'cash', n: 2 }] })
    expect(by.invalidIndexes.status).toBe('SKIPPED')
    // H1: los UNIQUE que la migración no pudo crear por duplicados, con el conteo de duplicados.
    expect(by.missingUniqueIndexes).toMatchObject({ status: 'WARN', count: 2, detail: { indexes: [
      { index: 'uq_orders_statuses_pcoderef', duplicates: 1 }, { index: 'sale_payments_one_collection_per_method', duplicates: 1 }
    ] } })
  })

  it('tenant sin tablas → chequeos SKIPPED, sin error', async () => {
    const report = await runTaxDiagnostics(db, { schema: 'tenant_empty', idStore: S })
    expect(report.checks.filter(c => c.key !== 'taxProfile').every(c => c.status === 'SKIPPED' || c.key === 'juridicaNoResponsable')).toBe(true)
  })

  it('valida el schema (solo [a-z0-9_]) antes de interpolarlo', async () => {
    await expect(runTaxDiagnostics(db, { schema: 'x"; DROP TABLE y; --', idStore: S })).rejects.toThrow('SCHEMA_INVALID')
  })

  it('withReadOnly (SQLite): una escritura dentro falla y la conexión vuelve a escribir después', async () => {
    await expect(withReadOnly(db, async () => await db.query(`INSERT INTO "${T}.sale_payments" VALUES ('z','s','x','COLLECTION','PENDING')`)))
      .rejects.toThrow(/readonly|read-only|attempt to write/i)
    await db.query(`DELETE FROM "${T}.sale_payments" WHERE "id" = 'never'`)
  })

  it('withReadOnly (Postgres): SET TRANSACTION READ ONLY primero y rollback siempre', async () => {
    const tx = { rollback: jest.fn(async () => undefined) }
    const sql: string[] = []
    const fake = {
      getDialect: () => 'postgres',
      transaction: jest.fn(async () => tx),
      query: jest.fn(async (text: string, opts: { transaction?: unknown }) => { expect(opts.transaction).toBe(tx); sql.push(text); return [] })
    } as unknown as Sequelize
    await expect(withReadOnly(fake, async select => { await select('SELECT 1'); throw new Error('boom') })).rejects.toThrow('boom')
    expect(sql).toEqual(['SET TRANSACTION READ ONLY', 'SELECT 1'])
    expect(tx.rollback).toHaveBeenCalledTimes(1)
  })
})
