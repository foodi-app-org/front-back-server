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
  const M = () => ({
    unique: require('../unique-index'),
    check: require('../unique-index-check'),
    runner: require('../tenant-runner'),
    umzug: require('../umzug.config'),
    m170: require('../../../../../../modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261201170000-orders-statuses-pcoderef-unique-enforced'),
    repair: require('../../../../../../modules/status_order/infrastructure/db/sequelize/migrations/repair-unique-indexes')
  })
  const sale = async (ref: string) => {
    const { RegisterSaleFactory } = require('../../../../../../modules/status_order/main/factories/register-sale.factory')
    const command = { input: [{ pId: 'mp', cantProducts: 1, refCodePid: `r-${ref}`, shoppingCartRefCode: `c-${ref}`, ProPrice: 1000, comments: '', dataOptional: [], dataExtra: [] }],
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, totalProductsPrice: 1000, change: 0, valueDelivery: 0, tip: 0 }

    return await RegisterSaleFactory({ idStore: STORE, financialEnabled: false, cashActor: () => { throw new Error('x') }, command, publish: async () => undefined })
      .execute(command, { userId: 'owner-1' })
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

  // ADR-P10 (2026-12-08): los casos sobre duplicados de pCodeRef, UNIQUE parcial, la FK sale_tax_lines→orders_statuses y el
  // renombre de freeze-tax-family probaban reparaciones de las tablas de venta anteriores, que la migración
  // 20261208100000-sale-history-cutover elimina. La unicidad global de la referencia vive ahora en sale_index.

  it('TENANT_SCHEMA_OUTDATED: tenant marcado → la venta se rechaza sin escribir; tras migrar, el reintento vende', async () => {
    const { runTenantMigrations, isTenantSchemaOutdated, TENANT_SCHEMA_OUTDATED, stopOutdatedRetry } = M().runner
    const failing = jest.fn(async () => { throw Object.assign(new Error('lock'), { parent: { code: 'SQLITE_BUSY' } }) })

    await runTenantMigrations({ ignoreBootFlag: true, storeIds: [STORE], migrate: failing, retry: false })
    expect(isTenantSchemaOutdated(STORE)).toBe(true)
    const blocked = await sale('OUTDATED-1')

    expect(blocked).toMatchObject({ success: false, message: TENANT_SCHEMA_OUTDATED })
    expect((await q(`SELECT 1 FROM "${t()}.sale_index" WHERE "pCodeRef"='OUTDATED-1'`)).length).toBe(0)
    // Mesas / pendientes NO consultan la marca (alcance: solo registerSale).
    await runTenantMigrations({ ignoreBootFlag: true, storeIds: [STORE], migrate: async () => [], retry: false })
    stopOutdatedRetry()
    expect(isTenantSchemaOutdated(STORE)).toBe(false)
    expect((await sale('OUTDATED-1')).success).toBe(true)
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
