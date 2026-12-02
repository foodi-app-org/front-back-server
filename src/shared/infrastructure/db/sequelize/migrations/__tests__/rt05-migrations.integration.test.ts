/** @jest-environment node */
import { createTenantSandbox } from '../../../../../../modules/cash_management/__tests__/support/tenant-sandbox'

/**
 * RT-05 migraciones SQLite del lote (tenant REAL migrado con umzug): tenant sucio con duplicados de pCodeRef,
 * repair, N29 (errores inesperados), N36 (UNIQUE parcial), N31 (FK ausente), TENANT_SCHEMA_OUTDATED con reintento,
 * renombre 172000 → 165000 de freeze-tax-family y orden real de ejecución de umzug.
 */
const STORE = 'rt05-mig-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })
jest.setTimeout(180_000)

describe('RT-05 migraciones SQLite', () => {
  const db = () => sandbox.db.connect()
  const t = () => sandbox.db.tenant
  const q = async <T = any>(s: string, r: Record<string, unknown> = {}) => await db().query(s, { type: 'SELECT', replacements: r }) as T[]
  const x = async (s: string, r: Record<string, unknown> = {}) => { await db().query(s, { replacements: r }) }
  const M = () => ({
    unique: require('../unique-index'),
    check: require('../unique-index-check'),
    runner: require('../tenant-runner'),
    umzug: require('../umzug.config'),
    m170: require('../../../../../../modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261201170000-orders-statuses-pcoderef-unique-enforced'),
    repair: require('../../../../../../modules/status_order/infrastructure/db/sequelize/migrations/repair-unique-indexes')
  })
  const META = () => `"${t()}.migrations_meta_alls"`
  const sale = async (ref: string) => {
    const { RegisterSaleFactory } = require('../../../../../../modules/status_order/main/factories/register-sale.factory')
    const command = { input: [{ pId: 'mp', cantProducts: 1, refCodePid: `r-${ref}`, shoppingCartRefCode: `c-${ref}`, ProPrice: 1000, comments: '', dataOptional: [], dataExtra: [] }],
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, totalProductsPrice: 1000, change: 0, valueDelivery: 0, tip: 0 }
    return await RegisterSaleFactory({ idStore: STORE, financialEnabled: false, cashActor: () => { throw new Error('x') }, command, publish: async () => undefined })
      .execute(command, { userId: 'owner-1' })
  }

  /** Reconstruye orders_statuses SIN el UNIQUE de pCodeRef (tenant legado sucio), conservando FKs entrantes. */
  const makeDirty = async () => {
    const table = `${t()}.orders_statuses`
    const [{ sql }] = await q<{ sql: string }>('SELECT sql FROM sqlite_master WHERE type=\'table\' AND name=:n', { n: table })
    const indexes = await q<{ sql: string, name: string }>('SELECT sql, name FROM sqlite_master WHERE type=\'index\' AND tbl_name=:n AND sql IS NOT NULL', { n: table })
    const cleaned = sql.replace(/(`pCodeRef`[^,]*?) UNIQUE/i, "$1")
    for (const ix of indexes) if (/pcoderef/i.test(ix.name)) await x(`DROP INDEX "${ix.name}"`)
    if (cleaned === sql) return
    await x('PRAGMA foreign_keys=OFF'); await x('PRAGMA legacy_alter_table=ON')
    await x(`ALTER TABLE \`${table}\` RENAME TO \`${table}_old\``)
    await x(cleaned)
    await x(`INSERT INTO \`${table}\` SELECT * FROM \`${table}_old\``)
    await x(`DROP TABLE \`${table}_old\``)
    for (const ix of indexes) if (!/uq_orders_statuses_pcoderef/.test(ix.name)) await x(ix.sql)
    await x('PRAGMA legacy_alter_table=OFF'); await x('PRAGMA foreign_keys=ON')
  }
  const cloneOrder = async (fromRef: string, newRef: string) => {
    const cols = (await q<{ name: string }>(`PRAGMA table_info("${t()}.orders_statuses")`)).map(c => `"${c.name}"`)
    const sel = cols.map(c => c === '"stPId"' ? `'${newRef}-id'` : c === '"id"' ? `'${newRef}-id2'` : c === '"pCodeRef"' ? `'${newRef}'` : c).join(',')
    await x(`INSERT INTO "${t()}.orders_statuses" (${cols.join(',')}) SELECT ${sel} FROM "${t()}.orders_statuses" WHERE "pCodeRef"=:r`, { r: fromRef })
  }

  beforeAll(async () => {
    await sandbox.setup()
    await sandbox.db.models.Product.schema(t()).create({ pId: 'mp', idStore: STORE, pName: 'mp', pCode: 'mp', pState: 1, sTateLogistic: 1, ProPrice: 1000, stock: 0, manageStock: false } as never)
    expect((await sale('BASE-1')).success).toBe(true)
  })
  afterAll(async () => { M().runner.stopOutdatedRetry(); await sandbox.teardown() })

  it('orden real de umzug: glob por módulo, no por timestamp (inversiones documentadas); 150000<165000<170000<171000', async () => {
    const names = (await M().umzug.getMigrationPaths('all')).map((p: string) => require('path').basename(p, '.ts'))
    const idx = (n: string) => names.indexOf(n)
    expect(idx('20261201165000-freeze-tax-family')).toBeLessThan(idx('20261201170000-orders-statuses-pcoderef-unique-enforced'))
    expect(idx('20261201170000-orders-statuses-pcoderef-unique-enforced')).toBeLessThan(idx('20261201171000-sale-tax-lines-fk-restrict'))
    const inversions = names.slice(1).filter((n: string, i: number) => names[i].slice(0, 14) > n.slice(0, 14)).length
    console.log(`RT05 umzug inversions=${inversions} total=${names.length}`)
    expect(inversions).toBeGreaterThan(0) // Documenta: el timestamp NO define el orden entre módulos.
  })

  it('tenant sucio: duplicados de pCodeRef → 170000 queda registrada sin índice, siguientes migraciones aplican, la venta funciona, repair falla con la lista y luego crea el índice', async () => {
    await makeDirty()
    await cloneOrder('BASE-1', 'DUP-A'); await cloneOrder('BASE-1', 'DUP-B')
    await x(`UPDATE "${t()}.orders_statuses" SET "pCodeRef"='DUP' WHERE "pCodeRef" IN ('DUP-A','DUP-B')`)
    expect((await q(`SELECT 1 FROM "${t()}.orders_statuses" WHERE "pCodeRef"='DUP'`)).length).toBe(2)
    // Re-ejecutar 165000/170000/171000 como si estuvieran pendientes.
    await x(`DELETE FROM ${META()} WHERE "name" IN ('20261201165000-freeze-tax-family','20261201170000-orders-statuses-pcoderef-unique-enforced','20261201171000-sale-tax-lines-fk-restrict')`)
    const applied = (await (await M().umzug.createUmzugMigrator(t())).up()).map((m: { name: string }) => m.name)
    expect(applied).toEqual(expect.arrayContaining(['20261201165000-freeze-tax-family', '20261201170000-orders-statuses-pcoderef-unique-enforced', '20261201171000-sale-tax-lines-fk-restrict']))
    expect(await M().check.checkUniqueIndexes(db(), t())).toEqual([expect.objectContaining({ index: 'uq_orders_statuses_pcoderef', duplicates: ['DUP x2'] })])
    expect((await sale('AFTER-DIRTY')).success).toBe(true)
    const report = await M().repair.repairUniqueIndexes(db(), t())
    expect(report.pCodeRef).toEqual({ error: expect.stringContaining('DUP x2') })
    expect(M().repair.repairFailed(report)).toBe(true)
    await x(`UPDATE "${t()}.orders_statuses" SET "pCodeRef"='DUP-RENAMED' WHERE "stPId"='DUP-B-id'`)
    const fixed = await M().repair.repairUniqueIndexes(db(), t())
    expect(fixed.pCodeRef).toMatchObject({ status: 'CREATED' })
    expect(M().repair.repairFailed(fixed)).toBe(false)
    // Venta duplicada ahora la detiene el índice (idempotente: "ya registrada").
    expect((await sale('AFTER-DIRTY')).message).toMatch(/already/i)
    expect((await M().repair.repairUniqueIndexes(db(), t())).pCodeRef).toMatchObject({ status: 'PRESENT' })
  })

  it('[RT-05-04] N36: un UNIQUE PARCIAL sobre pCodeRef NO debe contarse como garantía (alreadyEnforced)', async () => {
    await makeDirty()
    await x(`CREATE UNIQUE INDEX "rt05_partial_pcoderef" ON "${t()}.orders_statuses" ("pCodeRef") WHERE "pCodeRef" LIKE 'ZZ%'`)
    const outcome = await M().unique.ensureUniqueIndex(db(), M().m170.pCodeRefUniqueSpec(db(), t()), 'check')
    // Prueba de que el parcial no protege: dos ventas con la misma referencia fuera del predicado.
    await cloneOrder('BASE-1', 'NP-1'); await cloneOrder('BASE-1', 'NP-2')
    await x(`UPDATE "${t()}.orders_statuses" SET "pCodeRef"='NOPROT' WHERE "pCodeRef" IN ('NP-1','NP-2')`)
    const dup = (await q(`SELECT 1 FROM "${t()}.orders_statuses" WHERE "pCodeRef"='NOPROT'`)).length
    expect({ status: outcome.status, dup }).toEqual({ status: 'MISSING', dup: 2 })
  })

  it('N29: un error inesperado durante 170000 se relanza (umzug no la registra)', async () => {
    await x(`DELETE FROM "${t()}.orders_statuses" WHERE "pCodeRef"='NOPROT'`)
    await x('DROP INDEX IF EXISTS "rt05_partial_pcoderef"')
    await makeDirty()
    const spy = jest.spyOn(db(), 'query').mockImplementation((async (sql: string, ...rest: unknown[]) => {
      if (/CREATE UNIQUE INDEX/.test(String(sql))) throw new Error('SQLITE_IOERR: disk I/O error')
      return await (jest.requireActual('sequelize').Sequelize.prototype.query as Function).call(db(), sql, ...rest)
    }) as never)
    await expect(M().m170.up(db().getQueryInterface(), t())).rejects.toThrow('disk I/O error')
    spy.mockRestore()
  })

  it('[RT-05-05] N31: la FK sale_tax_lines→orders_statuses ausente en SQLite se reporta (MISSING) y las huérfanas hacen fallar repair, check y diagnostics', async () => {
    expect(await q(`PRAGMA foreign_key_list("${t()}.sale_tax_lines")`)).toEqual([])
    const clean = await M().repair.repairUniqueIndexes(db(), t())
    // Sin huérfanas: se informa la FK ausente (no SKIPPED mudo); no es un fallo (SQLite no puede añadirla sin reconstruir la tabla).
    expect([clean.saleTaxLinesFk, M().repair.repairFailed(clean)]).toEqual(['MISSING', false])
    const cols = (await q<{ name: string }>(`PRAGMA table_info("${t()}.sale_tax_lines")`))
    const values: Record<string, unknown> = {}
    for (const c of cols) values[c.name] = c.name === 'saleId' ? 'NO-EXISTE' : c.name === 'id' ? 'orphan-1' : /At$/.test(c.name) ? new Date().toISOString() : /Minor|rate|Base|amount/i.test(c.name) ? '0' : 'x'
    await x(`INSERT INTO "${t()}.sale_tax_lines" (${cols.map(c => `"${c.name}"`).join(',')}) VALUES (${cols.map(c => `:${c.name}`).join(',')})`, values)
    const dirty = await M().repair.repairUniqueIndexes(db(), t())
    expect([dirty.saleTaxLinesFk, M().repair.repairFailed(dirty)]).toEqual(['NOT_VALID_ORPHANS', true])
    expect(await M().check.checkUniqueIndexes(db(), t())).toEqual(expect.arrayContaining([{ index: 'sale_tax_lines_sale_fk', table: 'sale_tax_lines', duplicates: ['huérfana NO-EXISTE'] }]))
    const diag = await require('../../../../../../modules/taxes/infrastructure/tax-diagnostics').runTaxDiagnostics(db(), { schema: t(), idStore: STORE })
    expect(diag.checks.find((c: { key: string }) => c.key === 'notValidForeignKeys')).toMatchObject({ status: 'WARN', detail: [{ fk: 'sale_tax_lines_sale_fk', status: 'NOT_VALID_ORPHANS', orphans: ['NO-EXISTE'] }] })
    await x(`DELETE FROM "${t()}.sale_tax_lines" WHERE "id"='orphan-1'`)
  })

  it('TENANT_SCHEMA_OUTDATED: tenant marcado → la venta se rechaza sin escribir; tras migrar, el reintento vende', async () => {
    const { runTenantMigrations, isTenantSchemaOutdated, TENANT_SCHEMA_OUTDATED, stopOutdatedRetry } = M().runner
    const failing = jest.fn(async () => { throw Object.assign(new Error('lock'), { parent: { code: 'SQLITE_BUSY' } }) })
    await runTenantMigrations({ ignoreBootFlag: true, storeIds: [STORE], migrate: failing, retry: false })
    expect(isTenantSchemaOutdated(STORE)).toBe(true)
    const blocked = await sale('OUTDATED-1')
    expect(blocked).toMatchObject({ success: false, message: TENANT_SCHEMA_OUTDATED })
    expect((await q(`SELECT 1 FROM "${t()}.orders_statuses" WHERE "pCodeRef"='OUTDATED-1'`)).length).toBe(0)
    // Mesas / pendientes NO consultan la marca (alcance: solo registerSale).
    await runTenantMigrations({ ignoreBootFlag: true, storeIds: [STORE], migrate: async () => [], retry: false })
    stopOutdatedRetry()
    expect(isTenantSchemaOutdated(STORE)).toBe(false)
    expect((await sale('OUTDATED-1')).success).toBe(true)
  })

  it('freeze-tax-family renombrada (172000 → 165000): base que ya corrió 172000 re-ejecuta 165000 idempotente', async () => {
    await x(`DELETE FROM ${META()} WHERE "name"='20261201165000-freeze-tax-family'`)
    await x(`INSERT INTO ${META()} ("name","created_at","updated_at") VALUES ('20261201172000-freeze-tax-family', :n, :n)`, { n: new Date().toISOString() }).catch(async () =>
      await x(`INSERT INTO ${META()} ("name") VALUES ('20261201172000-freeze-tax-family')`))
    const applied = (await (await M().umzug.createUmzugMigrator(t())).up()).map((m: { name: string }) => m.name)
    expect(applied).toEqual(['20261201165000-freeze-tax-family'])
    expect((await (await M().umzug.createUmzugMigrator(t())).up())).toEqual([])
    const cols = (await q<{ name: string }>(`PRAGMA table_info("${t()}.sale_tax_lines")`)).map(c => c.name)
    expect(cols).toEqual(expect.arrayContaining(['family', 'dianCode']))
    // Queda una fila huérfana en el meta (172000) que ninguna migración declara.
    expect((await q(`SELECT 1 FROM ${META()} WHERE "name"='20261201172000-freeze-tax-family'`)).length).toBe(1)
    expect((await sale('AFTER-RENAME')).success).toBe(true)
  })

  it('segundo tenant en el MISMO archivo SQLite: nombres de índice globales no deben dejarlo sin UNIQUE ni romper la migración', async () => {
    const store2 = 'rt05-mig-it-2'
    await sandbox.db.models.User.schema('public').create({ id: 'owner-2', email: 'owner-2@test.local', name: 'owner-2' })
    await sandbox.db.models.Store.schema('public').create({ idStore: store2, id: 'owner-2', storeName: 'T2', deliveryTimeMinutes: 30, emailStore: 't2@test.local', storePhone: '3000000001' })
    const t2 = require('@shared/utils/tenant.utils').getTenantName(store2)
    let error: string | null = null
    try { await (await M().umzug.createUmzugMigrator(t2)).up() } catch (e) { error = (e as Error).message }
    const missing = error ? null : await M().check.checkUniqueIndexes(db(), t2)
    expect({ error, missing }).toEqual({ error: null, missing: [] })
  })
})
