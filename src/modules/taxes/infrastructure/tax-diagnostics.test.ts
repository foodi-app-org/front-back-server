/** @jest-environment node */
import { QueryTypes, Sequelize } from 'sequelize'

import { insertSales, saleHistorySchema } from '../../status_order/__tests__/support/sale-history-fixture'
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
    // El perfil legal vive en `public`, como en producción (MigrationFolder.Public).
    'CREATE TABLE "public.store_legal_profiles" ("idStore" TEXT, "personType" TEXT, "taxRegime" TEXT)',
    `CREATE TABLE "${T}.product_models" ("pId" TEXT, "pName" TEXT, "idStore" TEXT, "pState" INTEGER, "taxCode" TEXT, "vat" REAL, "manageStock" INTEGER, "stock" REAL)`,
    `CREATE TABLE "${T}.stock_history" ("id" TEXT, "pId" TEXT, "delta" REAL)`,
    `CREATE TABLE "${T}.accounting_accounts" ("id" TEXT, "code" TEXT, "systemKey" TEXT)`,
    `CREATE TABLE "${T}.journal_entry_lines" ("id" TEXT, "idStore" TEXT, "accountId" TEXT, "debitMinor" INTEGER, "creditMinor" INTEGER)`,
    `CREATE TABLE "${T}.sale_payments" ("id" TEXT, "saleId" TEXT, "payId" TEXT, "direction" TEXT, "status" TEXT)`
  ]

  for (const sql of ddl) await db.query(sql)
  const data = [
    `INSERT INTO "public.app_configurations" VALUES ('c1','STORE','${S}','StoreSettings','taxEnabled','true'),('c2','STORE','${S}','StoreSettings','taxDefaultCode','"IVA_19"')`,
    `INSERT INTO "public.store_legal_profiles" VALUES ('${S}','JURIDICA','NO_RESPONSABLE_IVA')`,
    `INSERT INTO "${T}.product_models" VALUES ('p1','A','${S}',1,NULL,19,1,5),('p2','B','${S}',1,'IVA_19',0,1,3),('p3','C','${S}',1,'',0,0,0),('p4','D','${S}',-1,NULL,19,1,0)`,
    `INSERT INTO "${T}.stock_history" VALUES ('h1','p1',5),('h2','p2',1)`,
    `INSERT INTO "${T}.accounting_accounts" VALUES ('a1','138095','PENDING_SETTLEMENT'),('a2','1105','CASH')`,
    `INSERT INTO "${T}.journal_entry_lines" VALUES ('l1','${S}','a1',9007199254740993,0),('l2','${S}','a1',0,3),('l3','${S}','a2',500,0)`,
    `INSERT INTO "${T}.sale_payments" VALUES ('y1','s1','cash','COLLECTION','CONFIRMED'),('y2','s1','cash','COLLECTION','CONFIRMED'),('y3','s1','card','COLLECTION','CONFIRMED')`
  ]

  for (const sql of data) await db.query(sql)
  // ADR-P10: sales in the light history; sale_index keeps pCodeRef unique, so a duplicate reference cannot be stored.
  await saleHistorySchema(db, T)
  await insertSales(db, T, [
    { id: 's1', ref: 'R1', status: 'ok', createdAt: '2026-11-10 15:00:00.000 +00:00', netTotal: 1, taxEngineVersion: 1 },
    { id: 's3', ref: 'R2', status: 'ok', createdAt: '2026-11-10 15:00:00.000 +00:00', netTotal: 1 }
  ])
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
    expect(by.duplicatePCodeRef).toMatchObject({ status: 'OK', count: 0 })
    expect(by.stockKardexMismatch).toMatchObject({ count: 1, detail: [expect.objectContaining({ pId: 'p2', stock: 3, kardex: 1, difference: 2 })] })
    // Saldo exacto en unidades menores (> 2^53): sin float.
    expect(by.pendingSettlement1345).toMatchObject({ status: 'WARN', detail: { balanceMinor: '9007199254740990' } })
    expect(by.salesWithoutTaxEngineVersion).toMatchObject({ status: 'OK', count: 1 })
    expect(by.notValidForeignKeys).toMatchObject({ status: 'OK', count: 0 })
    expect(by.duplicateCollections).toMatchObject({ count: 1, detail: [{ saleId: 's1', payId: 'cash', n: 2 }] })
    expect(by.invalidIndexes.status).toBe('SKIPPED')
    // H1: los UNIQUE que la migración no pudo crear por duplicados, con el conteo de duplicados.
    expect(by.missingUniqueIndexes).toMatchObject({ status: 'WARN', count: 1, detail: { indexes: [
      { index: 'sale_payments_one_collection_per_method', duplicates: 1 }
    ] } })
  })

  it('C3: sin la columna avisa de la migración pendiente; con ella cuenta los exentos solo si la tienda no declaró', async () => {
    const pending = Object.fromEntries((await runTaxDiagnostics(db, { schema: T, idStore: S })).checks.map(c => [c.key, c]))

    expect(pending.exemptWithoutProducerDeclaration).toMatchObject({ status: 'WARN', count: 0, detail: expect.stringContaining('20261205110000') })

    const X = 'tenant_exempt'

    await db.query('ALTER TABLE "public.store_legal_profiles" ADD COLUMN "exemptProducer" INTEGER')
    // Una tabla homónima en el esquema del comercio no se lee: la declaración sale de `public`.
    await db.query(`CREATE TABLE "${X}.store_legal_profiles" ("idStore" TEXT, "personType" TEXT, "taxRegime" TEXT, "exemptProducer" INTEGER)`)
    await db.query(`INSERT INTO "${X}.store_legal_profiles" VALUES ('undeclared','JURIDICA','NO_RESPONSABLE_IVA',1)`)
    await db.query(`CREATE TABLE "${X}.product_models" ("pId" TEXT, "pName" TEXT, "idStore" TEXT, "pState" INTEGER, "taxCode" TEXT, "vat" REAL, "manageStock" INTEGER, "stock" REAL)`)
    await db.query('INSERT INTO "public.store_legal_profiles" VALUES (\'undeclared\',\'NATURAL\',\'RESPONSABLE_IVA\',NULL),(\'retailer\',\'NATURAL\',\'RESPONSABLE_IVA\',0)')
    await db.query(`INSERT INTO "${X}.product_models" VALUES ('e1','Carne','undeclared',1,'IVA_EXENTO',0,0,0),('e2','Pan','undeclared',1,'IVA_19',0,0,0),('e3','Borrado','undeclared',-1,'IVA_EXENTO',0,0,0),('e4','Huevos','retailer',1,'IVA_EXENTO',0,0,0)`)
    const check = async (idStore: string) => (await runTaxDiagnostics(db, { schema: X, idStore })).checks.find(c => c.key === 'exemptWithoutProducerDeclaration')

    expect(await check('undeclared')).toMatchObject({ status: 'WARN', count: 1, detail: [{ pId: 'e1', pName: 'Carne' }] })
    expect(await check('retailer')).toMatchObject({ status: 'OK', count: 0 })
    const profile = (await runTaxDiagnostics(db, { schema: X, idStore: 'undeclared' })).checks.find(c => c.key === 'taxProfile')

    expect(profile?.detail).toMatchObject({ legal: { personType: 'NATURAL', taxRegime: 'RESPONSABLE_IVA' } })
  })

  it('C6: lista las categorías con tarifa por renovar y cuántos productos del comercio las usan', async () => {
    const X = 'tenant_alerts'

    await db.query(`CREATE TABLE "${X}.product_models" ("pId" TEXT, "pName" TEXT, "idStore" TEXT, "pState" INTEGER, "taxCode" TEXT, "vat" REAL, "manageStock" INTEGER, "stock" REAL)`)
    await db.query(`INSERT INTO "${X}.product_models" VALUES ('b1','Bolsa','${S}',1,'INC_BOLSA',0,0,0),('b2','Bolsa grande','${S}',1,'INC_BOLSA',0,0,0),('b3','Borrada','${S}',-1,'INC_BOLSA',0,0,0),('b4','Pan','${S}',1,'IVA_19',0,0,0)`)
    const at = (iso: string) => runTaxDiagnostics(db, { schema: X, idStore: S, now: new Date(iso) }).then(r => r.checks.find(c => c.key === 'taxRateAlerts'))

    // Lejos del fin de año: nada que avisar.
    expect(await at('2026-06-01T15:00:00Z')).toMatchObject({ status: 'OK', count: 0, detail: [] })
    // A menos de 30 días del 31 de diciembre: certificación por renovar, 2 productos activos la usan.
    expect(await at('2026-12-05T15:00:00Z')).toMatchObject({ status: 'WARN', count: 2, detail: [{ code: 'INC_BOLSA', kind: 'RENEWAL_DUE', until: '2026-12-31', products: 2 }] })
    // Pasado el año sin actualizar el catálogo: se sigue cobrando la tarifa anterior.
    expect(await at('2027-01-10T15:00:00Z')).toMatchObject({ status: 'WARN', detail: [{ code: 'INC_BOLSA', kind: 'STALE', until: '2026-12-31', products: 2 }] })
    // Comercio que no usa la categoría: se informa sin alarma.
    expect(await runTaxDiagnostics(db, { schema: X, idStore: 'otra-tienda', now: new Date('2026-12-05T15:00:00Z') }).then(r => r.checks.find(c => c.key === 'taxRateAlerts')))
      .toMatchObject({ status: 'OK', count: 0, detail: [{ code: 'INC_BOLSA', kind: 'RENEWAL_DUE', products: 0 }] })
  })

  it('2.1: cuenta productos y complementos de otro comercio y sin comercio asignado', async () => {
    const X = 'tenant_foreign'

    await db.query(`CREATE TABLE "${X}.product_models" ("pId" TEXT, "pName" TEXT, "idStore" TEXT, "pState" INTEGER, "taxCode" TEXT, "vat" REAL, "manageStock" INTEGER, "stock" REAL)`)
    await db.query(`CREATE TABLE "${X}.products_extras" ("exPid" TEXT, "idStore" TEXT)`)
    await db.query(`INSERT INTO "${X}.product_models" VALUES ('f1','Propio','${S}',1,NULL,0,0,0),('f2','Ajeno','otra',1,NULL,0,0,0),('f3','Ajeno 2','otra',1,NULL,0,0,0),('f4','Sin comercio',NULL,1,NULL,0,0,0),('f5','Vacio','',1,NULL,0,0,0)`)
    await db.query(`INSERT INTO "${X}.products_extras" VALUES ('x1','${S}'),('x2','otra'),('x3','')`)
    const check = (await runTaxDiagnostics(db, { schema: X, idStore: S })).checks.find(c => c.key === 'foreignCatalogItems')

    expect(check).toMatchObject({ status: 'WARN', count: 3, detail: { foreignProducts: 2, unassignedProducts: 2, foreignExtras: 1, unassignedExtras: 1 } })
    // Sin tabla de complementos se informa solo de productos; el tenant base no tiene filas ajenas.
    const base = (await runTaxDiagnostics(db, { schema: T, idStore: S })).checks.find(c => c.key === 'foreignCatalogItems')

    expect(base).toMatchObject({ status: 'OK', count: 0, detail: { foreignProducts: 0, unassignedProducts: 0, foreignExtras: null, unassignedExtras: null } })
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
      query: jest.fn(async (text: string, opts: { transaction?: unknown }) => { expect(opts.transaction).toBe(tx); sql.push(text)

 return [] })
    } as unknown as Sequelize

    await expect(withReadOnly(fake, async select => { await select('SELECT 1'); throw new Error('boom') })).rejects.toThrow('boom')
    expect(sql).toEqual(['SET TRANSACTION READ ONLY', 'SELECT 1'])
    expect(tx.rollback).toHaveBeenCalledTimes(1)
  })
})
