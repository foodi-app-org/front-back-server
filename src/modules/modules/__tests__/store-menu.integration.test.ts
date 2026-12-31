/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * El menú de una tienda nueva, sembrado por las migraciones reales: cabe en las
 * columnas, no repite rutas y el SUPERADMIN puede ver cada entrada.
 */
const STORE = 'store-menu-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

describe('Menú de la tienda — integración SQLite', () => {
  beforeAll(() => sandbox.setup())
  afterAll(() => sandbox.teardown())

  const rows = async <T>(sql: string) => await sandbox.db.connect().query(sql, { type: 'SELECT' }) as T[]
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`

  it('siembra los grupos en orden, con prioridades enteras y rutas que caben en la columna', async () => {
    const modules = await rows<{ mName: string; mPath: string; mPriority: number }>(
      `SELECT "mName","mPath","mPriority" FROM ${table('modules')} ORDER BY "mPriority"`)

    expect(modules.map(m => m.mName)).toEqual([
      'Inicio', 'Ventas', 'Caja y contabilidad', 'Catálogo', 'Inventario', 'Compras', 'Clientes', 'Reportes', 'Tienda', 'Usuarios y roles'
    ])
    for (const m of modules) {
      expect(Number.isInteger(Number(m.mPriority))).toBe(true)
      expect(m.mPath.length).toBeLessThanOrEqual(50)
    }
  })

  it('cada pantalla aparece una sola vez y la contabilidad no se duplica', async () => {
    const subs = await rows<{ smPath: string; smName: string }>(`SELECT "smPath","smName" FROM ${table('sub_modules')}`)
    const paths = subs.map(s => s.smPath)

    expect(new Set(paths).size).toBe(paths.length)
    expect(paths.filter(p => p === 'finance/accounting')).toHaveLength(1)
    expect(paths).toEqual(expect.arrayContaining(['finance/refunds', 'finance/cancellations', 'finance/corrections', 'finance/cash', 'configuration/notifications']))
    for (const p of paths) expect(p.length).toBeLessThanOrEqual(50)
  })

  it('Conciliación de cobros solo se ofrece a quien puede abrirla', async () => {
    const { modulesResolvers } = require('../interfaces/graphql/resolvers/modules.resolver') as typeof import('../interfaces/graphql/resolvers/modules.resolver')
    const [{ mId }] = await rows<{ mId: string }>(`SELECT "mId" FROM ${table('sub_modules')} WHERE "smPath"='orders/reconciliation'`)
    const offered = async (permissions: Record<string, string[]>) => {
      const context = { restaurant: STORE, access: { idStore: STORE, isOwner: false, permissions } } as unknown as Parameters<typeof modulesResolvers.Type.Module.subModules>[2]
      const found = await modulesResolvers.Type.Module.subModules({ dataValues: { mId } }, {}, context) as unknown as Array<{ smPath?: string, dataValues?: { smPath?: string } }>

      return found.map(item => item.dataValues?.smPath ?? item.smPath).includes('orders/reconciliation')
    }

    expect(await offered({ orders: ['read'], cash: ['read'] })).toBe(false)
    expect(await offered({ orders: ['read'], finance: ['read'] })).toBe(true)
  })

  it('una tienda nueva no trae mesas inventadas', async () => {
    expect(await rows(`SELECT "tableId" FROM ${table('store_tables')}`)).toEqual([])
  })

  it('Recompensas aparece una vez bajo Tienda con la vista settings', async () => {
    const found = await rows<{ smName: string; view: string; mPath: string }>(
      `SELECT s."smName", s."view", m."mPath" FROM ${table('sub_modules')} s JOIN ${table('modules')} m ON m."mId" = s."mId" WHERE s."smPath" = 'rewards'`)

    expect(found).toEqual([{ smName: 'Recompensas', view: 'settings', mPath: 'configuration' }])
  })

  it('Dispositivos aparece una vez bajo Tienda con la vista settings', async () => {
    const found = await rows<{ smName: string; view: string; mPath: string; smIcon: string }>(
      `SELECT s."smName", s."view", m."mPath", s."smIcon" FROM ${table('sub_modules')} s JOIN ${table('modules')} m ON m."mId" = s."mId" WHERE s."smPath" = 'configuration/devices'`)

    expect(found).toEqual([{ smName: 'Dispositivos', view: 'settings', mPath: 'configuration', smIcon: 'IconQrCode' }])
  })

  it('Plan y pagos aparece una vez, al final de Tienda, con la vista settings', async () => {
    const found = await rows<{ smName: string; view: string; smPath: string }>(
      `SELECT s."smName", s."view", s."smPath" FROM ${table('sub_modules')} s JOIN ${table('modules')} m ON m."mId" = s."mId" WHERE m."mPath" = 'configuration' ORDER BY s."smPriority"`)

    expect(found.filter(s => s.smPath === 'plans')).toHaveLength(1)
    expect(found[found.length - 1]).toEqual({ smName: 'Plan y pagos', view: 'settings', smPath: 'plans' })
  })

  it('Facturación electrónica aparece una vez bajo Caja y contabilidad', async () => {
    const found = await rows<{ smName: string; view: string; mPath: string }>(
      `SELECT s."smName", s."view", m."mPath" FROM ${table('sub_modules')} s JOIN ${table('modules')} m ON m."mId" = s."mId" WHERE s."smPath" = 'finance/electronic-invoicing'`)

    expect(found).toEqual([{ smName: 'Facturación electrónica', view: 'finance', mPath: 'finance' }])
  })

  it('el SUPERADMIN tiene lectura en todas las vistas del menú, también las de submódulos', async () => {
    const views = await rows<{ view: string }>(
      `SELECT "view" FROM ${table('modules')} UNION SELECT "view" FROM ${table('sub_modules')}`)
    const [role] = await rows<{ permissions: string }>(`SELECT "permissions" FROM ${table('roles')} WHERE "name"='SUPERADMIN'`)
    const permissions = typeof role.permissions === 'string' ? JSON.parse(role.permissions) : role.permissions

    for (const { view } of views) expect(permissions[view.toLowerCase()]).toContain('read')
  })
})
