/** @jest-environment node */
import { MemoryRateLimitStore, RateLimiter } from '../../../shared/infrastructure/security/rate-limiter'
import {
 clearAccessLocks, clearLoginAttempts, LOGIN_EMAIL_LIMIT, readAccessLocks
} from '../../auth/infrastructure/services/access-locks'
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * RBAC + empleados + invitaciones sobre SQLite con migraciones reales.
 * Dos comercios (A y B) para verificar el aislamiento entre tenants.
 */
const STORE_A = 'rbac-store-a'
const STORE_B = 'rbac-store-b'
const OWNER_A = 'owner-a'
const OWNER_B = 'owner-b'
const sandbox = createTenantSandbox(STORE_A, { id: OWNER_A })

jest.setTimeout(180_000)

/* eslint-disable @typescript-eslint/no-require-imports */
type Ctx = { User: { id: string } | null, restaurant: string | null, access?: unknown }

let app: {
  enforcePolicy: (policy: unknown, ctx: Ctx) => Promise<void>
  loadAccess: (ctx: Ctx) => Promise<any>
  Q: Record<string, unknown>
  M: Record<string, unknown>
  models: any
  Employee: any
  Invitation: any
  Membership: any
  WhatsappSession: any
  tenant: (store: string) => string
  EmployeesService: any
  InvitationAcceptanceService: any
  WhatsappSessionsService: any
  modulesResolvers: any
}
const gatewayState = new Map<string, string>()
const sentWhatsapp: Array<{ session: string, phone: string, message: string }> = []
const sentEmails: Array<{ to: string, html: string }> = []
const fakeGateway = {
  start: async (id: string) => {
    gatewayState.set(id, gatewayState.get(id) ?? 'qr_pending')

    return { status: gatewayState.get(id), qr: gatewayState.get(id) === 'ready' ? null : 'QR-DATA', phone: null }
  },
  status: async (id: string) => ({ status: gatewayState.get(id) ?? 'disconnected', qr: null, phone: gatewayState.get(id) === 'ready' ? '573001112233' : null }),
  send: async (session: string, phone: string, message: string) => {
    if (gatewayState.get(session) !== 'ready') return { ok: false, reason: 'SESSION_NOT_READY', message: 'no listo' }
    sentWhatsapp.push({ session, phone, message })

    return { ok: true }
  },
  logout: async (id: string) => { gatewayState.set(id, 'disconnected')

 return { ok: true as const, remote: 'confirmed' as const } }
}
const fakeEmail = { send: async (input: { to: string, html: string }) => { sentEmails.push(input) } }
const fakeHasher = { hash: async (v: string) => `h:${v}`, compare: async (v: string, h: string) => h === `h:${v}` }
const ctx = (userId: string | null, store: string | null): Ctx => ({ User: userId ? { id: userId } : null, restaurant: store })
const expectCode = async (promise: Promise<unknown>, code: string) => {
  await expect(promise).rejects.toMatchObject({ extensions: expect.objectContaining({ code }) })
}
const tokenFrom = (text: string): string => {
  const match = /invitation\/([^\s"<]+)/.exec(text)

  if (!match) throw new Error('No se encontró el enlace de invitación')

  return decodeURIComponent(match[1])
}
let roleCashier: string
let roleManager: string
let roleSuperadminA: string
const createRole = async (store: string, name: string, permissions: Record<string, string[]>) => {
  const role = await app.models.Role.schema(app.tenant(store)).create({
    idStore: store, name, priority: 5, state: 1, permissions
  })

  return role.idRole as string
}
const createActiveEmployee = async (store: string, userId: string, idRole: string, status = 'ACTIVE') => {
  await app.models.User.schema('public').create({ id: userId, email: `${userId}@test.local`, name: userId })
    .catch(() => undefined)

  return await app.Employee.schema(app.tenant(store)).create({
    idStore: store, idUser: userId, idRole, status, eState: 1, eEmail: `${userId}@test.local`
  })
}
let lockClock = Date.parse('2026-12-02T10:00:00Z')
const lockLimiter = new RateLimiter(() => lockClock, new MemoryRateLimitStore())
const employeesService = async (userId: string, store: string, now?: () => Date) => {
  const access = await app.loadAccess(ctx(userId, store))

  return new app.EmployeesService({
    access,
    gateway: fakeGateway,
    whatsapp: new app.WhatsappSessionsService(access, fakeGateway),
    email: fakeEmail,
    now,
    accessLocks: {
      read: async (email: string | null, phone: string | null) => await readAccessLocks(email, phone, lockLimiter, () => lockClock),
      clear: async (email: string | null, phone: string | null) => { await clearAccessLocks(email, phone, lockLimiter) }
    }
  })
}

beforeAll(async () => {
  await sandbox.setup()

  const { models } = sandbox.db
  const { getTenantName } = require('@shared/utils/tenant.utils')

  await models.User.schema('public').create({ id: OWNER_B, email: `${OWNER_B}@test.local`, name: OWNER_B })
  await models.Store.schema('public').create({
    idStore: STORE_B, id: OWNER_B, storeName: 'Tienda B', deliveryTimeMinutes: 30,
    emailStore: 'b@test.local', storePhone: '3000000001'
  })
  await (await sandbox.db.umzug.createUmzugMigrator(getTenantName(STORE_B))).up()

  const authorize = require('@shared/infrastructure/authorization/authorize')
  const policies = require('@shared/infrastructure/authorization/operation-policies')
  const employeeModels = require('@modules/employees/infrastructure/db/sequelize/models/sequelize-employee.model')

  app = {
    enforcePolicy: authorize.enforcePolicy,
    loadAccess: authorize.loadAccess,
    Q: policies.QUERY_POLICIES,
    M: policies.MUTATION_POLICIES,
    models,
    Employee: employeeModels.SequelizeEmployeeModel,
    Invitation: employeeModels.SequelizeEmployeeInvitationModel,
    Membership: require('@modules/employees/infrastructure/db/sequelize/models/sequelize-store-membership.model').SequelizeStoreMembershipModel,
    WhatsappSession: require('@modules/whatsapp_sessions/infrastructure/db/sequelize/models/sequelize-whatsapp-session.model').SequelizeWhatsappSessionModel,
    tenant: getTenantName,
    EmployeesService: require('@modules/employees/application/employees.service').EmployeesService,
    InvitationAcceptanceService: require('@modules/employees/application/invitation-acceptance.service').InvitationAcceptanceService,
    WhatsappSessionsService: require('@modules/whatsapp_sessions/application/whatsapp-sessions.service').WhatsappSessionsService,
    modulesResolvers: require('@modules/modules/interfaces/graphql/resolvers/modules.resolver').modulesResolvers
  }

  roleCashier = await createRole(STORE_A, 'CAJERO', { orders: ['read', 'create'], products: ['read'] })
  roleManager = await createRole(STORE_A, 'GERENTE', {
    orders: ['read', 'create', 'update', 'cancel'], products: ['read'], employees: ['read', 'create', 'update'], roles: ['read'], whatsapp: ['read']
  })
  const superadmin = await app.models.Role.schema(app.tenant(STORE_A)).findOne({ where: { name: 'SUPERADMIN' } })

  roleSuperadminA = superadmin.idRole

  await createActiveEmployee(STORE_A, 'cashier-1', roleCashier)
  await createActiveEmployee(STORE_A, 'manager-1', roleManager)
  await createActiveEmployee(STORE_A, 'suspended-1', roleCashier, 'SUSPENDED')
  await createActiveEmployee(STORE_A, 'stray-admin', roleSuperadminA)
})

afterAll(() => sandbox.teardown())

describe('Custodia de caja al quitar acceso', () => {
  it('protege el turno al suspender al empleado o cambiar su rol y permite suspenderlo después del cierre', async () => {
    const { CashServicesTenantFactory } = require('@modules/cash_management/main/factories/cash-services.factory')
    const { SequelizeRolesRepository } = require('@modules/roles/infrastructure/repositories/sequelize.controller.repository')
    const roleId = await createRole(STORE_A, 'CAJERO TURNO', { finance: ['create'], orders: ['create'] })
    const employee = await createActiveEmployee(STORE_A, 'cashier-active-shift', roleId)
    const access = await app.loadAccess(ctx(employee.idUser, STORE_A))
    const { operations, financialMethodReader } = CashServicesTenantFactory({
      id: employee.idUser, storeId: STORE_A,
      rbac: { isOwner: false, employeeId: employee.eId, roleId, permissions: access.permissions }
    })
    const register = await operations.saveRegister({
      code: 'CAJA-CUSTODIA', name: 'Caja custodia', defaultFloat: '50000.00', minimumFloat: '0.00',
      closingTolerance: '0.00', blindCountRequired: false, active: true
    })
    const [method] = (await financialMethodReader.findAll(STORE_A)).filter((item: { financialKind: string }) => item.financialKind === 'CASH')
    const details = [{ denominationMinor: '5000000', quantity: 1 }]
    const input = {
      registerId: register.id, details, source: 'TREASURY', reference: 'Tesorería',
      idempotencyKey: 'custody-open', selectedPaymentMethodIds: [method.payId]
    }
    const shift = await operations.open(input)
    const owner = await employeesService(OWNER_A, STORE_A)
    const roles = new SequelizeRolesRepository(app.tenant(STORE_A), STORE_A)

    await expectCode(owner.setStatus([employee.eId], 'SUSPENDED'), 'CASH_SHIFT_ACTIVE')
    await expectCode(owner.remove([employee.eId]), 'CASH_SHIFT_ACTIVE')
    await expectCode(owner.updateRole(employee.eId, roleCashier), 'CASH_SHIFT_ACTIVE')
    await expect(roles.removeMany([roleId])).rejects.toMatchObject({ code: 'CASH_SHIFT_ACTIVE' })

    const closing = await operations.begin(shift.id, shift.version)

    await operations.count({ sessionId: shift.id, phase: 'CLOSING', version: closing.version, details, idempotencyKey: 'custody-count' })
    const counted = await operations.getSession(shift.id)

    await operations.finalize({
      sessionId: shift.id, version: counted.version, retained: '50000.00',
      confirmedTransfer: false, idempotencyKey: 'custody-finalize'
    })
    await expect(owner.setStatus([employee.eId], 'SUSPENDED')).resolves.toBe(1)
    await expect(operations.open({ ...input, idempotencyKey: 'custody-stale-open' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })
})

describe('Migraciones', () => {
  it('el propietario tiene membresía ACTIVE con SUPERADMIN y el menú incluye Empleados', async () => {
    const owner = await app.Employee.schema(app.tenant(STORE_A)).findOne({ where: { idUser: OWNER_A } })

    expect(owner).toMatchObject({ status: 'ACTIVE', idRole: roleSuperadminA })

    const subs = await sandbox.db.connect().query(
      `SELECT "smPath","view" FROM "${app.tenant(STORE_A)}.sub_modules" WHERE "smPath" LIKE 'management%'`,
      { type: 'SELECT' }
    ) as Array<{ smPath: string, view: string }>

    expect(subs.map(s => s.view).sort()).toEqual(['employees', 'roles'])
  })
})

describe('Regresión: fechas en roles tras las migraciones', () => {
  it('no quedan fechas enteras en roles y getRoles responde', async () => {
    const rows = await sandbox.db.connect().query(
      `SELECT typeof("createdAt") AS tc, typeof("updatedAt") AS tu FROM "${app.tenant(STORE_A)}.roles"`,
      { type: 'SELECT' }
    ) as Array<{ tc: string, tu: string }>

    expect(rows.every(row => row.tc === 'text' && row.tu === 'text')).toBe(true)

    const { rolesResolvers } = require('@modules/roles/interfaces/graphql/resolvers/roles.resolver')
    const result = await rolesResolvers.Query.getRoles({}, { page: 1, max: 25 }, ctx(OWNER_A, STORE_A))

    expect(result.data.map((role: { name: string }) => role.name)).toContain('SUPERADMIN')
  })
})

describe('Autorización por operación', () => {
  it('sin sesión: las operaciones privadas responden UNAUTHENTICATED y las públicas pasan', async () => {
    await expectCode(app.enforcePolicy(app.Q.getAllSalesStore, ctx(null, STORE_A)), 'UNAUTHENTICATED')
    await expect(app.enforcePolicy(app.M.loginUser, ctx(null, null))).resolves.toBeUndefined()
    await expect(app.enforcePolicy(app.Q.employeeInvitationPreview, ctx(null, null))).resolves.toBeUndefined()
  })

  it('operaciones sin política o de plataforma se deniegan incluso al propietario', async () => {
    await expectCode(app.enforcePolicy(undefined, ctx(OWNER_A, STORE_A)), 'FORBIDDEN')
    await expectCode(app.enforcePolicy(app.M.createUser, ctx(OWNER_A, STORE_A)), 'FORBIDDEN')
    await expectCode(app.enforcePolicy(app.M.createModule, ctx(OWNER_A, STORE_A)), 'FORBIDDEN')
  })

  it('el cajero puede vender pero no anular, ni ver caja, ni administrar roles', async () => {
    const c = ctx('cashier-1', STORE_A)

    await expect(app.enforcePolicy(app.M.createOrder, c)).resolves.toBeUndefined()
    await expect(app.enforcePolicy(app.Q.productFoods, c)).resolves.toBeUndefined()
    await expect(app.enforcePolicy(app.Q.getFinancialPaymentMethods, c)).resolves.toBeUndefined()
    await expectCode(app.enforcePolicy(app.M.openCashSession, c), 'FORBIDDEN')
    await expectCode(app.enforcePolicy(app.M.cancelUnpaidSaleOrder, c), 'FORBIDDEN')
    await expectCode(app.enforcePolicy(app.Q.getCashSessions, c), 'FORBIDDEN')
    await expectCode(app.enforcePolicy(app.M.createRoleMutation, c), 'FORBIDDEN')
    await expectCode(app.enforcePolicy(app.M.deleteStore, c), 'FORBIDDEN')
  })

  it('solo el propietario puede eliminar el comercio', async () => {
    await expect(app.enforcePolicy(app.M.deleteStore, ctx(OWNER_A, STORE_A))).resolves.toBeUndefined()
    await expectCode(app.enforcePolicy(app.M.deleteStore, ctx('manager-1', STORE_A)), 'FORBIDDEN')
  })

  it('aislamiento: un usuario no puede operar en un comercio ajeno enviando su id en el header', async () => {
    await expectCode(app.enforcePolicy(app.Q.getAllSalesStore, ctx(OWNER_A, STORE_B)), 'TENANT_ACCESS_DENIED')
    await expectCode(app.enforcePolicy(app.M.createOrder, ctx('cashier-1', STORE_B)), 'TENANT_ACCESS_DENIED')
    // Incluso operaciones "authenticated" rechazan un header ajeno.
    await expectCode(app.enforcePolicy(app.Q.getUser, ctx('cashier-1', STORE_B)), 'TENANT_ACCESS_DENIED')
    await expect(app.enforcePolicy(app.Q.getUser, ctx('cashier-1', null))).resolves.toBeUndefined()
  })

  it('headers manipulados (prefijo tenant_, inyección) no otorgan acceso', async () => {
    await expectCode(app.enforcePolicy(app.Q.getAllSalesStore, ctx(OWNER_A, `tenant_${STORE_A}`)), 'TENANT_ACCESS_DENIED')
    await expectCode(app.enforcePolicy(app.Q.getAllSalesStore, ctx(OWNER_A, `${STORE_A}' OR '1'='1`)), 'TENANT_ACCESS_DENIED')
  })

  it('empleados suspendidos y roles SUPERADMIN asignados a empleados no otorgan acceso', async () => {
    await expectCode(app.enforcePolicy(app.Q.getAllSalesStore, ctx('suspended-1', STORE_A)), 'TENANT_ACCESS_DENIED')
    await expectCode(app.enforcePolicy(app.Q.getAllSalesStore, ctx('stray-admin', STORE_A)), 'TENANT_ACCESS_DENIED')
  })

  it('un rol desactivado revoca el acceso inmediatamente', async () => {
    const temp = await createRole(STORE_A, 'TEMPORAL', { orders: ['read'] })

    await createActiveEmployee(STORE_A, 'temp-1', temp)
    await expect(app.enforcePolicy(app.Q.getAllSalesStore, ctx('temp-1', STORE_A))).resolves.toBeUndefined()

    await app.models.Role.schema(app.tenant(STORE_A)).update({ state: 0 }, { where: { idRole: temp } })
    await expectCode(app.enforcePolicy(app.Q.getAllSalesStore, ctx('temp-1', STORE_A)), 'TENANT_ACCESS_DENIED')
  })
})

describe('Configuraciones por alcance', () => {
  it('un cajero guarda sus preferencias (USER) pero no las de la tienda (STORE)', async () => {
    const { appConfigurationResolvers } = require('@modules/app_configurations/interfaces/graphql/resolvers/app-configuration.resolver')
    const c = ctx('cashier-1', STORE_A)

    await app.enforcePolicy(app.M.upsertConfiguration, c)

    const mine = await appConfigurationResolvers.Mutation.upsertConfiguration({}, {
      input: { scope: 'USER', componentName: 'AppShell', key: 'theme', value: 'dark' }
    }, c)

    expect(mine.success).toBe(true)

    const store = await appConfigurationResolvers.Mutation.upsertConfiguration({}, {
      input: { scope: 'STORE', componentName: 'AppShell', key: 'theme', value: 'dark' }
    }, c)

    expect(store.success).toBe(false)
  })

  it('la configuración general (STORE) es exclusiva del propietario aunque el rol tenga settings:update', async () => {
    const { appConfigurationResolvers } = require('@modules/app_configurations/interfaces/graphql/resolvers/app-configuration.resolver')
    const roleSettings = await createRole(STORE_A, 'AJUSTES', { settings: ['read', 'update'] })

    await createActiveEmployee(STORE_A, 'settings-1', roleSettings)
    const input = { scope: 'STORE', componentName: 'StoreSettings', key: 'taxRate', value: 19 }
    const employeeCtx = ctx('settings-1', STORE_A)

    await app.enforcePolicy(app.M.upsertConfiguration, employeeCtx)
    expect((employeeCtx.access as { isOwner?: boolean } | undefined)?.isOwner).toBe(false)
    const employee = await appConfigurationResolvers.Mutation.upsertConfiguration({}, { input }, employeeCtx)

    expect(employee.success).toBe(false)
    expect(employee.message).toMatch(/propietario/)

    const ownerCtx = ctx(OWNER_A, STORE_A)

    await app.enforcePolicy(app.M.upsertConfiguration, ownerCtx)
    const owner = await appConfigurationResolvers.Mutation.upsertConfiguration({}, { input }, ownerCtx)

    expect(owner.success).toBe(true)
    expect(owner.data.value).toBe(19)
  })

  it('valida tipo, rango y llaves de los componentes conocidos', async () => {
    const { appConfigurationResolvers } = require('@modules/app_configurations/interfaces/graphql/resolvers/app-configuration.resolver')
    const owner = ctx(OWNER_A, STORE_A)

    await app.enforcePolicy(app.M.upsertConfiguration, owner)
    const upsert = (input: Record<string, unknown>) =>
      appConfigurationResolvers.Mutation.upsertConfiguration({}, { input }, owner)
    const rejected = async (input: Record<string, unknown>, message: RegExp) => {
      const result = await upsert(input)

      expect(result.success).toBe(false)
      expect(result.message).toMatch(message)
    }

    await rejected({ scope: 'STORE', componentName: 'StoreSettings', key: 'taxRate', value: 'abc' }, /número/)
    await rejected({ scope: 'STORE', componentName: 'StoreSettings', key: 'taxRate', value: 150 }, /entre 0 y 100/)
    await rejected({ scope: 'STORE', componentName: 'StoreSettings', key: 'inventada', value: true }, /no existe/)
    expect((await upsert({ scope: 'USER', componentName: 'StoreSettings', key: 'taxRate', value: 5 })).success).toBe(false)
    expect((await upsert({ scope: 'USER', componentName: 'UserPreferences', key: 'quietHoursFrom', value: '25:00' })).success).toBe(false)

    const mine = await upsert({ scope: 'USER', componentName: 'UserPreferences', key: 'startPage', value: '/sales' })

    expect(mine.success).toBe(true)

    // Read back decodes top-level strings (no '"/sales"').
    const read = await appConfigurationResolvers.Query.getConfigurations({}, { scope: 'USER', componentName: 'UserPreferences' }, owner)

    expect(read.find((item: { key: string }) => item.key === 'startPage')?.value).toBe('/sales')
  })
})

describe('Menú lateral desde el backend', () => {
  const menuFor = async (userId: string) => {
    const c = ctx(userId, STORE_A)

    await app.loadAccess(c)
    const modules = await app.modulesResolvers.Query.modules({}, {}, c)
    const result: Record<string, string[]> = {}

    for (const module of modules) {
      const subs = await app.modulesResolvers.Type.Module.subModules(module, {}, c)

      result[module.dataValues.mPath] = subs.map((s: any) => (s.dataValues ?? s).smPath)
    }

    return result
  }

  it('el cajero solo ve Ventas (sin devoluciones) y Catálogo de productos', async () => {
    const menu = await menuFor('cashier-1')

    expect(Object.keys(menu).sort()).toEqual(['orders', 'products'])
    expect(menu.orders).not.toContain('finance/refunds')
    expect(menu.products).not.toContain('categories')
  })

  it('el gerente ve Usuarios y roles con ambos submódulos', async () => {
    const menu = await menuFor('manager-1')

    expect(menu.management.sort()).toEqual(['management?tab=employees', 'management?tab=roles'])
  })
})

describe('Ciclo de vida de invitaciones', () => {
  const acceptance = () => new app.InvitationAcceptanceService(fakeHasher)

  it('invita por correo, acepta una sola vez y el empleado entra con sus permisos', async () => {
    const service = await employeesService(OWNER_A, STORE_A)
    const { eId, delivery } = await service.invite({
      name: 'Ana Pérez', email: 'Ana@Example.com', idRole: roleCashier, channel: 'EMAIL'
    })

    expect(delivery.status).toBe('SENT')
    expect(sentEmails.at(-1)?.to).toBe('ana@example.com')

    const token = tokenFrom(sentEmails.at(-1)!.html)

    expect(token).toBe(decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1]))

    // El token nunca se guarda en claro.
    const stored = await app.Invitation.schema(app.tenant(STORE_A)).findOne({ where: { eId } })

    expect(stored.tokenHash).not.toContain(token.split('.')[1])

    const preview = await acceptance().preview(token)

    expect(preview).toMatchObject({ storeName: 'Tienda de prueba', roleName: 'CAJERO', status: 'SENT', accountExists: false })
    expect(preview.email).toBe('an•••@example.com')

    // Sin acceso antes de aceptar.
    const result = await acceptance().accept(token, { password: 'secreta123' })

    expect(result).toMatchObject({ success: true, idStore: STORE_A })

    const user = await app.models.User.schema('public').findOne({ where: { email: 'ana@example.com' }, raw: true })

    await expect(app.enforcePolicy(app.M.createOrder, ctx(user.id, STORE_A))).resolves.toBeUndefined()
    await expectCode(app.enforcePolicy(app.M.cancelUnpaidSaleOrder, ctx(user.id, STORE_A)), 'FORBIDDEN')

    const index = await app.Membership.schema('public').findOne({ where: { userId: user.id, idStore: STORE_A } })

    expect(index.status).toBe('ACTIVE')

    // Same account retrying is idempotent; anyone else is rejected.
    await expect(acceptance().accept(token, { password: 'secreta123' })).resolves.toMatchObject({ success: true })
    await expectCode(acceptance().accept(token, { password: 'no-es-la-clave' }), 'INVITATION_ALREADY_USED')
  })

  it('reintentar con la misma cuenta tras aceptar responde éxito; otra contraseña no', async () => {
    const service = await employeesService(OWNER_A, STORE_A)
    const { delivery } = await service.invite({ name: 'Jaime', email: 'jaime@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const token = decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1])

    await expect(acceptance().accept(token, { password: 'secreta123' })).resolves.toMatchObject({ success: true })
    await expect(acceptance().accept(token, { password: 'secreta123' })).resolves.toMatchObject({ success: true, idStore: STORE_A })
    await expectCode(acceptance().accept(token, { password: 'otra-clave-123' }), 'INVITATION_ALREADY_USED')
  })

  it('la reparación mueve store_memberships sin esquema a public (SQLite)', async () => {
    const db = sandbox.db.connect()
    const migration = require('@modules/employees/infrastructure/db/sequelize/migrations/public/ddl/20261129150210-fix-store-memberships-schema')

    await db.query('CREATE TABLE IF NOT EXISTS "store_memberships" ("id" TEXT PRIMARY KEY, "userId" TEXT, "idStore" TEXT, "eId" TEXT, "status" TEXT, "createdAt" TEXT, "updatedAt" TEXT)')
    await db.query(`INSERT INTO "store_memberships" VALUES ('legacy-1','legacy-user','${STORE_A}','legacy-e','ACTIVE','2026-11-29 00:00:00.000 +00:00','2026-11-29 00:00:00.000 +00:00')`)

    await migration.up(db.getQueryInterface(), 'public')

    const legacy = await db.query('SELECT name FROM sqlite_master WHERE type=\'table\' AND name=\'store_memberships\'', { type: 'SELECT' })

    expect(legacy).toHaveLength(0)
    const moved = await app.Membership.schema('public').findOne({ where: { userId: 'legacy-user' } })

    expect(moved?.status).toBe('ACTIVE')
  })

  it('tokens alterados, de otro comercio o con formato inválido se rechazan', async () => {
    const service = await employeesService(OWNER_A, STORE_A)
    const { delivery } = await service.invite({ name: 'Beto', email: 'beto@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const token = decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1])
    const secret = token.split('.')[1]

    await expectCode(acceptance().preview(`${STORE_B}.${secret}`), 'INVITATION_INVALID')
    await expectCode(acceptance().preview(`${STORE_A}.${secret.slice(0, -2)}xx`), 'INVITATION_INVALID')
    await expectCode(acceptance().preview('basura'), 'INVITATION_INVALID')
  })

  it('reenviar invalida el enlace anterior y las invitaciones vencen', async () => {
    const service = await employeesService(OWNER_A, STORE_A)
    const { eId, delivery } = await service.invite({ name: 'Caro', email: 'caro@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const first = decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1])
    const resent = await service.resend(eId, 'EMAIL')
    const second = decodeURIComponent(resent.inviteUrl.split('/invitation/')[1])

    await expectCode(acceptance().accept(first, { password: 'secreta123' }), 'INVITATION_INVALID')

    const later = new app.InvitationAcceptanceService(fakeHasher, () => new Date(Date.now() + 100 * 3600_000))

    await expectCode(later.accept(second, { password: 'secreta123' }), 'INVITATION_EXPIRED')
    expect((await later.preview(second)).status).toBe('EXPIRED')
  })

  it('volver a invitar tras una revocación reutiliza la fila y emite otro enlace', async () => {
    const service = await employeesService(OWNER_A, STORE_A)
    const input = { name: 'Nueva invitación', email: 'volver-a-invitar@example.com', idRole: roleCashier, channel: 'EMAIL' as const }
    const initial = await service.invite(input)

    await service.revokeInvitation(initial.eId)
    await expectCode(service.resend(initial.eId, 'EMAIL'), 'EMPLOYEE_ALREADY_ACTIVE')

    const replacement = await service.invite(input)

    expect(replacement.eId).toBe(initial.eId)
    expect(replacement.delivery.inviteUrl).not.toBe(initial.delivery.inviteUrl)
    expect((await service.list({ search: input.email })).data).toEqual([
      expect.objectContaining({ eId: initial.eId, status: 'INVITED' })
    ])
    const originalToken = decodeURIComponent(initial.delivery.inviteUrl.split('/invitation/')[1])

    await expectCode(acceptance().accept(originalToken, { password: 'secreta123' }), 'INVITATION_INVALID')
  })

  it('al reenviar se puede corregir el número de WhatsApp (solo invitaciones pendientes)', async () => {
    const service = await employeesService(OWNER_A, STORE_A)
    const { eId } = await service.invite({ name: 'Kevin', email: 'kevin@example.com', phone: '3000000001', idRole: roleCashier, channel: 'EMAIL' })

    await service.resend(eId, 'EMAIL', null, '+57 321 784 8482')
    const row = await app.Employee.schema(app.tenant(STORE_A)).findOne({ where: { eId } })

    expect(row.ePhone).toBe('573217848482')

    await expectCode(service.resend(eId, 'EMAIL', null, '12'), 'BAD_USER_INPUT')
  })

  it('una cuenta existente debe probar su contraseña para aceptar', async () => {
    await app.models.User.schema('public').create({ id: 'existing-1', email: 'dora@example.com', name: 'Dora', password: 'h:original123' })
    const service = await employeesService(OWNER_A, STORE_A)
    const { delivery } = await service.invite({ name: 'Dora', email: 'dora@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const token = decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1])

    expect((await acceptance().preview(token)).accountExists).toBe(true)
    await expectCode(acceptance().accept(token, { password: 'otra-clave-123' }), 'ACCOUNT_EXISTS_WRONG_PASSWORD')
    await expect(acceptance().accept(token, { password: 'original123' })).resolves.toMatchObject({ success: true })
  })

  it('la sesión de la cuenta invitada acepta sin contraseña; la de otra cuenta no', async () => {
    await app.models.User.schema('public').create({ id: 'google-1', email: 'gina@example.com', name: 'Gina', password: 'h:google-sub' })
    const service = await employeesService(OWNER_A, STORE_A)
    const { delivery } = await service.invite({ name: 'Gina', email: 'gina@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const token = decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1])

    expect(await acceptance().preview(token, 'google-1')).toMatchObject({ accountExists: true, sessionMatches: true })
    expect((await acceptance().preview(token, 'cashier-1')).sessionMatches).toBe(false)

    await expectCode(acceptance().accept(token, {}, 'cashier-1'), 'BAD_USER_INPUT')
    await expect(acceptance().accept(token, {}, 'google-1')).resolves.toMatchObject({ success: true, idStore: STORE_A })
    await expect(app.enforcePolicy(app.M.createOrder, ctx('google-1', STORE_A))).resolves.toBeUndefined()
  })

  it('el enlace usa http y un host enlazable (IP LAN vía nip.io) en desarrollo', async () => {
    const service = await employeesService(OWNER_A, STORE_A)
    const { delivery } = await service.invite({ name: 'Iván', email: 'ivan@example.com', idRole: roleCashier, channel: 'EMAIL' })

    expect(delivery.inviteUrl).toMatch(/^http:\/\/(\d{1,3}(-\d{1,3}){3}\.nip\.io|\d{1,3}(\.\d{1,3}){3}|localhost):3000\/invitation\//)
  })

  it('una invitación pendiente no se acepta mientras el beneficio está en pausa; se conserva y se acepta al recuperarse', async () => {
    const service = await employeesService(OWNER_A, STORE_A)
    const { eId, delivery } = await service.invite({ name: 'Iris', email: 'iris@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const token = decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1])
    const gates = require('@shared/infrastructure/authorization/feature-gates')
    let state = 'RESTRICTED'
    const asked: Array<[string, string]> = []

    gates.registerFeatureAccessChecker(async (store: string, feature: string) => {
      asked.push([store, feature])

      return state === 'RESTRICTED' ? { allowed: false, state } : { allowed: true }
    })
    try {
      await expect(acceptance().accept(token, { password: 'secreta123' })).rejects.toMatchObject({ message: expect.stringContaining('Tu invitación sigue vigente'), extensions: { code: 'FEATURE_LOCKED' } })
      expect(asked).toEqual([[STORE_A, 'employees.invite']]) // the inviting store, never the caller's header
      // Nothing is deleted: the invitation stays pending and no account was created.
      const pending = await app.Invitation.schema(app.tenant(STORE_A)).findOne({ where: { eId } })

      expect(pending.status).not.toBe('ACCEPTED')
      expect(await app.models.User.schema('public').findOne({ where: { email: 'iris@example.com' } })).toBeNull()
      state = 'PROVISIONAL'
      await expect(acceptance().accept(token, { password: 'secreta123' })).resolves.toMatchObject({ success: true, idStore: STORE_A })
    } finally {
      gates.registerFeatureAccessChecker(null)
    }
  })

  it('revocar una invitación impide aceptarla', async () => {
    const service = await employeesService(OWNER_A, STORE_A)
    const { eId, delivery } = await service.invite({ name: 'Eva', email: 'eva@example.com', idRole: roleCashier, channel: 'EMAIL' })

    await service.revokeInvitation(eId)
    await expectCode(acceptance().accept(decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1]), { password: 'secreta123' }), 'INVITATION_INVALID')
  })

  it('un error de correo deja la invitación FAILED pero con enlace para compartir', async () => {
    const access = await app.loadAccess(ctx(OWNER_A, STORE_A))
    const failing = new app.EmployeesService({
      access, gateway: fakeGateway, whatsapp: new app.WhatsappSessionsService(access, fakeGateway),
      email: { send: async () => { throw new Error('SMTP caído') } }
    })
    const { delivery } = await failing.invite({ name: 'Fede', email: 'fede@example.com', idRole: roleCashier, channel: 'EMAIL' })

    expect(delivery).toMatchObject({ status: 'FAILED', error: 'SMTP caído' })
    await expect(acceptance().accept(decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1]), { password: 'secreta123' }))
      .resolves.toMatchObject({ success: true })
  })
})

describe('Reglas de asignación y administración', () => {
  it('nadie puede asignar SUPERADMIN ni un rol con más permisos que los propios', async () => {
    const owner = await employeesService(OWNER_A, STORE_A)

    await expectCode(owner.invite({ name: 'Xavier', email: 'x@example.com', idRole: roleSuperadminA, channel: 'EMAIL' }), 'ROLE_NOT_ASSIGNABLE')

    const finance = await createRole(STORE_A, 'CONTADOR', { finance: ['read', 'approve'] })
    const manager = await employeesService('manager-1', STORE_A)

    await expectCode(manager.invite({ name: 'Yolanda', email: 'y@example.com', idRole: finance, channel: 'EMAIL' }), 'ROLE_NOT_ASSIGNABLE')
    await expect(manager.invite({ name: 'Zoe', email: 'z@example.com', idRole: roleCashier, channel: 'EMAIL' })).resolves.toBeTruthy()
  })

  it('no se puede suspender al propietario ni a uno mismo; sí a otros empleados', async () => {
    const owner = await employeesService(OWNER_A, STORE_A)
    const rows = await app.Employee.schema(app.tenant(STORE_A)).findAll({ where: { idUser: [OWNER_A, 'manager-1', 'cashier-1'] } })
    const byUser = Object.fromEntries(rows.map((r: any) => [r.idUser, r.eId]))

    await expectCode(owner.setStatus([byUser[OWNER_A]], 'SUSPENDED'), 'FORBIDDEN')

    const manager = await employeesService('manager-1', STORE_A)

    await expectCode(manager.setStatus([byUser['manager-1']], 'SUSPENDED'), 'FORBIDDEN')

    await expect(owner.setStatus([byUser['cashier-1']], 'SUSPENDED')).resolves.toBe(1)
    await expectCode(app.enforcePolicy(app.M.createOrder, ctx('cashier-1', STORE_A)), 'TENANT_ACCESS_DENIED')
    await expect(owner.setStatus([byUser['cashier-1']], 'ACTIVE')).resolves.toBe(1)
    await expect(app.enforcePolicy(app.M.createOrder, ctx('cashier-1', STORE_A))).resolves.toBeUndefined()
  })

  it('la cuenta activa determina la fila propia y protege la membresía del propietario', async () => {
    const owner = await employeesService(OWNER_A, STORE_A)
    const manager = await employeesService('manager-1', STORE_A)
    const ownerEmail = `${OWNER_A}@test.local`
    const managerEmail = 'manager-1@test.local'
    const ownerView = (await owner.list({})).data
    const managerView = (await manager.list({})).data
    const ownerRow = ownerView.find(row => row.email === ownerEmail)!
    const managerRow = managerView.find(row => row.email === managerEmail)!

    expect(ownerRow).toMatchObject({ isSelf: true, isOwner: true })
    expect(managerRow).toMatchObject({ isSelf: true, isOwner: false })
    expect(managerView.find(row => row.eId === ownerRow.eId)).toMatchObject({ isSelf: false, isOwner: true })
    expect(ownerView.find(row => row.eId === managerRow.eId)).toMatchObject({ isSelf: false, isOwner: false })

    await expectCode(owner.manageableEmployee(ownerRow.eId), 'FORBIDDEN')
    await expectCode(manager.manageableEmployee(ownerRow.eId), 'FORBIDDEN')
    await expectCode(manager.manageableEmployee(managerRow.eId), 'FORBIDDEN')
    await expect(owner.manageableEmployee(managerRow.eId)).resolves.toMatchObject({ eId: managerRow.eId })
  })

  it('bloqueo por reintentos: se ve en el listado con su hora de fin y solo el dueño lo quita', async () => {
    const email = 'cashier-1@test.local'

    for (let i = 0; i < LOGIN_EMAIL_LIMIT.limit; i++) await lockLimiter.consume(`login:email:${email}`, LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs)

    const owner = await employeesService(OWNER_A, STORE_A)
    const rowOf = async (svc: any) => (await svc.list({})).data.find((row: any) => row.email === email)
    const locked = await rowOf(owner)

    expect(locked.accessLocks).toEqual([{ reason: 'PASSWORD_ATTEMPTS', retryAt: new Date(lockClock + LOGIN_EMAIL_LIMIT.windowMs) }])
    // Otro empleado sin intentos: sin bloqueos.
    expect((await owner.list({})).data.find((row: any) => row.email === 'manager-1@test.local').accessLocks).toEqual([])

    const manager = await employeesService('manager-1', STORE_A)

    await expectCode(manager.unlockAccess(locked.eId), 'FORBIDDEN')
    expect((await rowOf(owner)).accessLocks).toHaveLength(1)

    await expect(owner.unlockAccess(locked.eId)).resolves.toBe(1)
    expect((await rowOf(owner)).accessLocks).toEqual([])

    // Cuando vence la ventana se libera solo.
    for (let i = 0; i < LOGIN_EMAIL_LIMIT.limit; i++) await lockLimiter.consume(`login:email:${email}`, LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs)
    lockClock += LOGIN_EMAIL_LIMIT.windowMs + 1
    expect((await rowOf(owner)).accessLocks).toEqual([])
  })

  it('invitar un correo ajeno no deja ver ni quitar sus bloqueos: solo cuando la persona ya se unió', async () => {
    const email = 'manager-1@test.local'; const key = `login:email:${email}`

    for (let i = 0; i < LOGIN_EMAIL_LIMIT.limit; i++) await lockLimiter.consume(key, LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs)
    const outsider = await employeesService(OWNER_B, STORE_B)
    const row = await app.Employee.schema(app.tenant(STORE_B)).create({ idStore: STORE_B, status: 'INVITED', eState: 1, eEmail: email })
    const blocked = async () => (await lockLimiter.peek(key, LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs)).blocked

    expect((await outsider.list({})).data.find((item: any) => item.email === email)!.accessLocks).toEqual([])
    await expect(outsider.unlockAccess(row.eId)).resolves.toBe(0)
    await row.update({ status: 'REVOKED', idUser: 'manager-1' }); await expect(outsider.unlockAccess(row.eId)).resolves.toBe(0)
    expect(await blocked()).toBe(true)

    await row.update({ status: 'ACTIVE', idUser: null }); await expect(outsider.unlockAccess(row.eId)).resolves.toBe(0); await row.update({ idUser: 'manager-1' })

    // Suspendido sigue siendo de su equipo.
    await row.update({ status: 'SUSPENDED' }); await expect(outsider.unlockAccess(row.eId)).resolves.toBe(1); expect(await blocked()).toBe(false)
    await row.destroy()
  })

  it('aceptar una invitación gasta los intentos de inicio de sesión de la cuenta: el enlace no sirve para adivinar la clave', async () => {
    const { authRateLimiter } = require('@shared/infrastructure/security/rate-limiter')
    const { employeesResolvers } = require('@modules/employees/interfaces/graphql/resolvers/employees.resolver')
    const { BcryptEncrypterService } = require('@modules/auth/infrastructure/services/encrypter.service')
    const { SequelizeUserSecurityRepository } = require('@modules/auth/infrastructure/repositories/sequelize-user-security.repository')
    const email = 'victima@example.com'; const key = `login:email:${email}`

    await app.models.User.schema('public').create({ id: 'victima', email, name: 'Víctima', password: await new BcryptEncrypterService().hash('la-de-verdad') })
    await new SequelizeUserSecurityRepository().markPasswordSet('victima', new Date())
    const { delivery } = await (await employeesService(OWNER_A, STORE_A)).invite({ name: 'Víctima', email, idRole: roleCashier, channel: 'EMAIL' })
    const token = decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1])
    const accept = async (password: string) => await employeesResolvers.Mutation.acceptEmployeeInvitation(null, { token, password }, ctx(null, null))

    for (let i = 0; i < LOGIN_EMAIL_LIMIT.limit; i++) await expectCode(accept(`intento-${i}`), 'ACCOUNT_EXISTS_WRONG_PASSWORD')
    // Agotados, ni la clave correcta entra: no se puede saber si se acertó. El inicio de sesión comparte el tope.
    await expectCode(accept('la-de-verdad'), 'RATE_LIMITED')
    expect((await authRateLimiter.peek(key, LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs)).blocked).toBe(true)

    await authRateLimiter.clear([key]); await expectCode(accept('otra-mala'), 'ACCOUNT_EXISTS_WRONG_PASSWORD')
    await expect(accept('la-de-verdad')).resolves.toMatchObject({ success: true })
    expect(await authRateLimiter.consume(key, LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs)).toMatchObject({ remaining: LOGIN_EMAIL_LIMIT.limit - 1 })
  })

  it('el listado pierde el bloqueo al limpiar los intentos y un desbloqueo tardío no afecta la cuenta', async () => {
    const email = 'cashier-1@test.local'
    const key = `login:email:${email}`

    for (let i = 0; i < LOGIN_EMAIL_LIMIT.limit; i++) await lockLimiter.consume(key, LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs)

    const owner = await employeesService(OWNER_A, STORE_A)
    const employee = async () => (await owner.list({})).data.find(row => row.email === email)!
    const locked = await employee()

    expect(locked.accessLocks).toHaveLength(1)

    await clearLoginAttempts(email, lockLimiter)
    expect((await employee()).accessLocks).toEqual([])

    await lockLimiter.consume(key, LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs)
    await expect(owner.unlockAccess(locked.eId)).resolves.toBe(0)
    expect(await lockLimiter.consume(key, LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs))
      .toMatchObject({ remaining: LOGIN_EMAIL_LIMIT.limit - 2 })
    await clearLoginAttempts(email, lockLimiter)
  })

  it('el listado de un comercio no muestra empleados de otro', async () => {
    const ownerB = await employeesService(OWNER_B, STORE_B)
    const { data } = await ownerB.list({})

    expect(data.every((row: any) => !String(row.email).includes('example.com'))).toBe(true)
  })
})

describe('Sesiones de WhatsApp multi-tenant', () => {
  it('cada usuario vincula su propia sesión y nadie más puede usarla ni ver su QR', async () => {
    const ownerAccess = await app.loadAccess(ctx(OWNER_A, STORE_A))
    const ownerWa = new app.WhatsappSessionsService(ownerAccess, fakeGateway)
    const linked = await ownerWa.link('USER')

    expect(linked).toMatchObject({ scope: 'USER', status: 'qr_pending', qr: 'QR-DATA', canManage: true })

    const managerAccess = await app.loadAccess(ctx('manager-1', STORE_A))
    const managerWa = new app.WhatsappSessionsService(managerAccess, fakeGateway)

    await expectCode(managerWa.get(linked.id), 'FORBIDDEN')
    await expectCode(managerWa.disconnect(linked.id), 'FORBIDDEN')
    expect((await managerWa.listSenders()).find((s: any) => s.id === linked.id)).toBeUndefined()

    // Otro comercio tampoco la ve aunque conozca el id.
    const ownerBAccess = await app.loadAccess(ctx(OWNER_B, STORE_B))

    await expectCode(new app.WhatsappSessionsService(ownerBAccess, fakeGateway).get(linked.id), 'FORBIDDEN')
  })

  it('el WhatsApp del comercio requiere whatsapp:update para vincular y no expone el QR a quien solo lo usa', async () => {
    const managerAccess = await app.loadAccess(ctx('manager-1', STORE_A))

    await expectCode(new app.WhatsappSessionsService(managerAccess, fakeGateway).link('STORE'), 'FORBIDDEN')

    const ownerAccess = await app.loadAccess(ctx(OWNER_A, STORE_A))
    const store = await new app.WhatsappSessionsService(ownerAccess, fakeGateway).link('STORE')
    const seenByManager = await new app.WhatsappSessionsService(managerAccess, fakeGateway).get(store.id)

    expect(seenByManager).toMatchObject({ canManage: false, qr: null })
  })

  it('invita por WhatsApp solo con una sesión lista y propia; registra remitente y destinatario', async () => {
    const owner = await employeesService(OWNER_A, STORE_A)

    await expectCode(
      owner.invite({ name: 'Gabo', email: 'gabo@example.com', phone: '3001234567', idRole: roleCashier, channel: 'WHATSAPP', sender: 'USER' }),
      'SENDER_NOT_AVAILABLE'
    )

    const session = await app.WhatsappSession.schema(app.tenant(STORE_A)).findOne({ where: { scope: 'USER', ownerUserId: OWNER_A } })

    gatewayState.set(session.remoteSessionId, 'ready')

    const { eId, delivery } = await owner.invite({
      name: 'Gabo', email: 'gabo@example.com', phone: '3001234567', idRole: roleCashier, channel: 'WHATSAPP', sender: 'USER'
    })

    expect(delivery).toMatchObject({ status: 'SENT', channel: 'WHATSAPP', senderType: 'USER' })
    expect(sentWhatsapp.at(-1)).toMatchObject({ session: session.remoteSessionId, phone: '573001234567' })
    expect(tokenFrom(sentWhatsapp.at(-1)!.message)).toContain(`${STORE_A}.`)

    const [record] = await owner.history(eId)

    expect(record).toMatchObject({ channel: 'WHATSAPP', senderType: 'USER', recipient: '573001234567', status: 'SENT' })

    // El gerente no puede enviar desde "Mi WhatsApp" del propietario: usa el suyo (no vinculado).
    const manager = await employeesService('manager-1', STORE_A)

    await expectCode(
      manager.invite({ name: 'Hugo', email: 'hugo@example.com', phone: '3007654321', idRole: roleCashier, channel: 'WHATSAPP', sender: 'USER' }),
      'SENDER_NOT_AVAILABLE'
    )
  })
})

describe('Revocación en tiempo real', () => {
  const published: Array<{ userId: string, idStore: string, kind: string, reason: string }> = []
  const events = { publish: async (event: any) => { published.push(event) } }
  const serviceWithEvents = async (userId: string) => {
    const access = await app.loadAccess(ctx(userId, STORE_A))

    return new app.EmployeesService({
      access, gateway: fakeGateway, whatsapp: new app.WhatsappSessionsService(access, fakeGateway), email: fakeEmail, events
    })
  }

  it('suspender, reactivar, cambiar rol y quitar publican el evento al empleado', async () => {
    const role = await createRole(STORE_A, 'MESERO', { orders: ['read'] })
    const member = await createActiveEmployee(STORE_A, 'waiter-1', role)
    const owner = await serviceWithEvents(OWNER_A)

    await owner.setStatus([member.eId], 'SUSPENDED')
    await owner.setStatus([member.eId], 'ACTIVE')
    await owner.updateRole(member.eId, roleCashier)
    await owner.remove([member.eId])

    expect(published.filter(e => e.userId === 'waiter-1').map(e => `${e.kind}:${e.reason}`)).toEqual([
      'REVOKED:SUSPENDED', 'CHANGED:PERMISSIONS_CHANGED', 'CHANGED:ROLE_CHANGED', 'REVOKED:REMOVED'
    ])
    expect(published.every(e => e.idStore === STORE_A)).toBe(true)
  })

  it('desactivar un rol revoca a sus miembros activos', async () => {
    const { PubSub } = require('graphql-subscriptions')
    const { notifyRoleMembers } = require('@modules/employees/infrastructure/realtime/notify-role-members')
    const { accessTopic } = require('@shared/infrastructure/realtime/access-events')
    const pubsub = new PubSub()
    const role = await createRole(STORE_A, 'TEMPORADA', { orders: ['read'] })

    await createActiveEmployee(STORE_A, 'season-1', role)

    const received: any[] = []

    await pubsub.subscribe(accessTopic('season-1'), (payload: any) => received.push(payload.accessChanged))

    await notifyRoleMembers(pubsub, STORE_A, [role], 'REVOKED', 'ROLE_DISABLED')
    expect(received).toEqual([expect.objectContaining({ idStore: STORE_A, kind: 'REVOKED', reason: 'ROLE_DISABLED' })])
  })

  it('la suscripción exige token y solo entrega eventos propios de esa tienda', async () => {
    const { PubSub } = require('graphql-subscriptions')
    const { accessChanged } = require('@shared/infrastructure/realtime/access-changed.subscription')
    const { pubsubAccessEvents } = require('@shared/infrastructure/realtime/access-events')
    const { JwtTokenService } = require('@modules/auth/infrastructure/services/jwt-token.service')
    const pubsub = new PubSub()

    expect(() => accessChanged.subscribe({}, { storeId: STORE_A }, { pubsub, connectionParams: {} }))
      .toThrow()

    const token = new JwtTokenService().generate({ sub: 'cashier-1', email: 'c@test.local', name: 'c' })
    const iterator = await accessChanged.subscribe({}, { storeId: STORE_A }, { pubsub, connectionParams: { authorization: `Bearer ${token}` } })
    const next = iterator.next()
    const publisher = pubsubAccessEvents(pubsub)

    await publisher.publish({ userId: 'manager-1', idStore: STORE_A, kind: 'REVOKED', reason: 'SUSPENDED' }) // otro usuario
    await publisher.publish({ userId: 'cashier-1', idStore: STORE_B, kind: 'REVOKED', reason: 'SUSPENDED' }) // otra tienda
    await publisher.publish({ userId: 'cashier-1', idStore: STORE_A, kind: 'REVOKED', reason: 'SUSPENDED' })

    const { value } = await next

    expect(value.accessChanged).toMatchObject({ idStore: STORE_A, kind: 'REVOKED', reason: 'SUSPENDED' })
    await iterator.return?.()
  })

  it('myAccessStatus distingue suspendido, retirado, dueño y ajeno', async () => {
    const { accessStatusOf } = require('@shared/infrastructure/authorization/access-resolver')

    expect(await accessStatusOf(OWNER_A, STORE_A)).toBe('OWNER')
    expect(await accessStatusOf('suspended-1', STORE_A)).toBe('SUSPENDED')
    expect(await accessStatusOf('waiter-1', STORE_A)).toBe('REVOKED')
    expect(await accessStatusOf('cashier-1', STORE_B)).toBe('NONE')
  })
})

describe('Invitaciones sin enlace: unirse a un comercio o crear el propio (/merchant)', () => {
  const verified = new Set<string>()
  const fakeSecurity = {
    get: async (id: string) => ({ authVersion: 0, passwordSetAt: null, emailVerifiedAt: verified.has(id) ? new Date() : null }),
    markPasswordSet: async () => undefined,
    markEmailVerified: async (id: string) => { verified.add(id) }
  }
  const acceptance = (now?: () => Date) => new app.InvitationAcceptanceService(fakeHasher, now, fakeSecurity)
  const PendingIndex = () => require('@modules/employees/infrastructure/db/sequelize/models/sequelize-pending-invitation.model').SequelizePendingInvitationModel.schema('public')
  const googleAccount = async (id: string, email: string, isVerified = true) => {
    await app.models.User.schema('public').create({ id, email, name: id, password: 'h:random' })
    if (isVerified) verified.add(id)
  }

  it('el invitado que entra con Google (sin enlace) ve la invitación y la acepta desde la sesión', async () => {
    const service = await employeesService(OWNER_A, STORE_A)
    const { eId } = await service.invite({ name: 'Leo', email: 'Leo@Example.com', idRole: roleCashier, channel: 'EMAIL' })

    expect(await PendingIndex().count({ where: { email: 'leo@example.com' } })).toBe(1)

    await googleAccount('leo-google', 'leo@example.com')

    const list = (await acceptance().listForAccount('leo-google')).items

    expect(list).toEqual([expect.objectContaining({ idStore: STORE_A, eId, storeName: 'Tienda de prueba', roleName: 'CAJERO' })])

    await expect(acceptance().acceptForAccount('leo-google', STORE_A, eId)).resolves.toMatchObject({ success: true, idStore: STORE_A })
    await expect(app.enforcePolicy(app.M.createOrder, ctx('leo-google', STORE_A))).resolves.toBeUndefined()

    // Consumida: desaparece del índice y el enlace ya no sirve.
    expect(await PendingIndex().count({ where: { email: 'leo@example.com' } })).toBe(0)
    expect((await acceptance().listForAccount('leo-google')).items).toEqual([])
    await expectCode(acceptance().acceptForAccount('leo-google', STORE_A, eId), 'INVITATION_ALREADY_USED')
  })

  it('sin correo verificado no se listan ni se aceptan invitaciones sin el enlace', async () => {
    const service = await employeesService(OWNER_A, STORE_A)
    const { eId } = await service.invite({ name: 'Uma', email: 'uma@example.com', idRole: roleCashier, channel: 'EMAIL' })

    await googleAccount('uma-unverified', 'uma@example.com', false)

    expect((await acceptance().listForAccount('uma-unverified')).items).toEqual([])
    await expectCode(acceptance().acceptForAccount('uma-unverified', STORE_A, eId), 'EMAIL_NOT_VERIFIED')
    // Sin repositorio de seguridad tampoco (no se puede probar el correo).
    expect((await new app.InvitationAcceptanceService(fakeHasher).listForAccount('uma-unverified')).items).toEqual([])
  })

  it('otra cuenta no puede aceptar una invitación ajena aunque conozca idStore y eId', async () => {
    const service = await employeesService(OWNER_A, STORE_A)
    const { eId } = await service.invite({ name: 'Ivo', email: 'ivo@example.com', idRole: roleCashier, channel: 'EMAIL' })

    await googleAccount('mallory', 'mallory@example.com')

    expect((await acceptance().listForAccount('mallory')).items).toEqual([])
    await expectCode(acceptance().acceptForAccount('mallory', STORE_A, eId), 'INVITATION_INVALID')
    await expectCode(acceptance().acceptForAccount('mallory', STORE_B, eId), 'INVITATION_INVALID')
    await expectCode(acceptance().acceptForAccount(null, STORE_A, eId), 'EMAIL_NOT_VERIFIED')
  })

  it('revocadas y vencidas no se listan; revocar limpia el índice', async () => {
    const service = await employeesService(OWNER_A, STORE_A)
    const revoked = await service.invite({ name: 'Rita', email: 'rita@example.com', idRole: roleCashier, channel: 'EMAIL' })

    await googleAccount('rita-google', 'rita@example.com')
    await service.revokeInvitation(revoked.eId)
    expect(await PendingIndex().count({ where: { email: 'rita@example.com' } })).toBe(0)
    expect((await acceptance().listForAccount('rita-google')).items).toEqual([])

    const expiring = await service.invite({ name: 'Eva', email: 'eva@example.com', idRole: roleCashier, channel: 'EMAIL' })

    await googleAccount('eva-google', 'eva@example.com')
    const later = () => new Date(Date.now() + 30 * 24 * 3600_000)

    expect((await acceptance(later).listForAccount('eva-google')).items).toEqual([])
    await expectCode(acceptance(later).acceptForAccount('eva-google', STORE_A, expiring.eId), 'INVITATION_EXPIRED')
  })

  it('quien tiene un comercio propio puede aceptar dos invitaciones por separado y conserva los tres accesos', async () => {
    const service = await employeesService(OWNER_A, STORE_A)
    const { eId } = await service.invite({ name: 'Owen', email: 'owen@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const otherRole = await createRole(STORE_B, 'VENTAS', { orders: ['read'] })
    const otherService = await employeesService(OWNER_B, STORE_B)
    const other = await otherService.invite({ name: 'Owen', email: 'owen@example.com', idRole: otherRole, channel: 'EMAIL' })

    await googleAccount('owen-google', 'owen@example.com')
    await app.models.Store.schema('public').create({
      idStore: 'owen-store', id: 'owen-google', storeName: 'Tienda Owen', deliveryTimeMinutes: 0,
      emailStore: 'owen@example.com', storePhone: '3000000002'
    })
    // Newer stale index entries must not hide usable invitations.
    await PendingIndex().bulkCreate(Array.from({ length: 21 }, (_, index) => ({
      email: 'owen@example.com',
      idStore: `missing-store-${index}`,
      eId,
      createdAt: new Date(Date.now() + 1000),
      expiresAt: new Date(Date.now() + 86_400_000)
    })))

    const firstPage = await acceptance().listForAccount('owen-google')

    expect(firstPage.items).toEqual([])
    expect(firstPage.nextPage).toBe(1)
    const secondPage = await acceptance().listForAccount('owen-google', firstPage.nextPage ?? 0)

    expect(secondPage.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ idStore: STORE_A, eId, roleName: 'CAJERO' }),
      expect.objectContaining({ idStore: STORE_B, eId: other.eId, roleName: 'VENTAS' })
    ]))
    await acceptance().acceptForAccount('owen-google', STORE_A, eId)
    expect((await acceptance().listForAccount('owen-google', 1)).items).toEqual([
      expect.objectContaining({ idStore: STORE_B, eId: other.eId })
    ])
    await acceptance().acceptForAccount('owen-google', STORE_B, other.eId)
    expect((await acceptance().listForAccount('owen-google')).items).toEqual([])

    const { listUserStores } = require('@shared/infrastructure/authorization/access-resolver')
    const stores = await listUserStores('owen-google')

    expect(stores).toEqual(expect.arrayContaining([
      expect.objectContaining({ idStore: 'owen-store', isOwner: true }),
      expect.objectContaining({ idStore: STORE_A, isOwner: false, roleName: 'CAJERO' }),
      expect.objectContaining({ idStore: STORE_B, isOwner: false, roleName: 'VENTAS' })
    ]))
  })

  it('el propietario no puede invitarse a su propio comercio', async () => {
    const owner = await app.models.User.schema('public').findOne({ where: { id: OWNER_A }, raw: true })
    const service = await employeesService(OWNER_A, STORE_A)

    await expectCode(service.invite({ name: 'Yo', email: owner.email, idRole: roleCashier, channel: 'EMAIL' }), 'BAD_USER_INPUT')
  })

  it('las nuevas operaciones exigen sesión de cuenta y no aplican a sesiones temporales', async () => {
    await expectCode(app.enforcePolicy(app.Q.myPendingInvitations, ctx(null, null)), 'UNAUTHENTICATED')
    await expectCode(app.enforcePolicy(app.M.acceptMyInvitation, ctx(null, null)), 'UNAUTHENTICATED')
    await expect(app.enforcePolicy(app.Q.myPendingInvitations, ctx('cashier-1', null))).resolves.toBeUndefined()
    const guard = require('@modules/auth/infrastructure/services/temporary-session.guard')

    expect(guard.TEMPORARY_SESSION_DENYLIST.has('myPendingInvitations')).toBe(true)
    expect(guard.TEMPORARY_SESSION_DENYLIST.has('acceptMyInvitation')).toBe(true)
  })
})

describe('Registro de comercio', () => {
  it('el dueño es siempre la cuenta en sesión, nunca el correo enviado por el cliente', async () => {
    await app.models.User.schema('public').create({ id: 'victim-1', email: 'victim@example.com', name: 'Victim' })
    const { StoreServicesPublic } = require('@modules/store/infrastructure/services')
    // Sin sesión no se crea nada aunque el correo exista.
    const anonymous = await StoreServicesPublic.create.execute(
      { storeName: 'Robada', emailStore: 'victim@example.com', storePhone: '3000000003', catStore: '' }, null
    )

    expect(anonymous).toMatchObject({ success: false, code: 'USER_NOT_FOUND' })
    expect(await app.models.Store.schema('public').count({ where: { id: 'victim-1' } })).toBe(0)
    const victim = await app.models.User.schema('public').findOne({ where: { id: 'victim-1' }, raw: true })

    expect(victim.idStore ?? null).toBeNull()
  })
})

describe('Tiempo real de caja: membresía en cada evento', () => {
  const tokenFor = (sub: string) => {
    const { JwtTokenService } = require('@modules/auth/infrastructure/services/jwt-token.service')

    return `Bearer ${new JwtTokenService().generate({ sub, email: `${sub}@test.local`, name: sub })}`
  }
  const subscribeCash = async (sub: string, storeId: string, pubsub: unknown) => {
    const { cashManagementChanged } = require('@modules/cash_management/interfaces/graphql/subscriptions/cash.subscription')

    return await cashManagementChanged.subscribe({}, { storeId }, {
      pubsub, connectionParams: { authorization: tokenFor(sub), restaurant: storeId }
    })
  }

  it('el dueño de otro comercio (o un exempleado) no puede escuchar la caja ajena', async () => {
    const { PubSub } = require('graphql-subscriptions')
    const pubsub = new PubSub()

    await expect(subscribeCash(OWNER_B, STORE_A, pubsub)).rejects.toBeTruthy()
    await expect(subscribeCash('suspended-1', STORE_A, pubsub)).rejects.toBeTruthy()
    // Su propio comercio sí.
    const own = await subscribeCash(OWNER_B, STORE_B, pubsub)

    expect((await own.next()).value.cashManagementChanged.kind).toBe('READY')
    await own.return?.()
  })

  it('un socket abierto se corta en el siguiente evento si suspenden al empleado', async () => {
    const { PubSub } = require('graphql-subscriptions')
    const { cashTopic } = require('@modules/cash_management/infrastructure/realtime/cash-topic')
    const pubsub = new PubSub()
    const role = await createRole(STORE_A, 'CAJA-RT', { finance: ['read'], orders: ['read', 'create'] })
    const employee = await createActiveEmployee(STORE_A, 'cash-rt-1', role)
    const iterator = await subscribeCash('cash-rt-1', STORE_A, pubsub)

    expect((await iterator.next()).value.cashManagementChanged.kind).toBe('READY')

    await employee.update({ status: 'SUSPENDED' })
    await pubsub.publish(cashTopic(STORE_A), { eventId: 'e1', storeId: STORE_A, topics: ['sessions'], kind: 'CHANGED' })

    await expect(iterator.next()).rejects.toBeTruthy()
  })
})

describe('Eliminar comercio (V0, V1, V2)', () => {
  const STORE_X = 'del-store-x'
  const OWNER_X = 'del-owner-x'
  const makeStore = async (idStore: string, ownerId: string) => {
    await app.models.User.schema('public').create({ id: ownerId, email: `${ownerId}@test.local`, name: ownerId, idStore })
      .catch(() => undefined)
    await app.models.Store.schema('public').create({
      idStore, id: ownerId, storeName: idStore, deliveryTimeMinutes: 0, emailStore: `${ownerId}@test.local`, storePhone: '3000000009'
    })
    const { getTenantName } = require('@shared/utils/tenant.utils')

    await (await sandbox.db.umzug.createUmzugMigrator(getTenantName(idStore))).up()
  }
  const deleteStore = (args: { idStore?: string }, context: Ctx) =>
    require('@modules/store/interfaces/graphql/resolvers/store.resolver').storeResolvers.Mutation.deleteStore({}, args, context)

  beforeAll(async () => { await makeStore(STORE_X, OWNER_X) })

  it('V0: el dueño de otro comercio no puede borrar un comercio ajeno pasando su id', async () => {
    const result = await deleteStore({ idStore: STORE_X }, ctx(OWNER_B, STORE_B))

    expect(result).toMatchObject({ success: false })
    expect(await app.models.Store.schema('public').count({ where: { idStore: STORE_X } })).toBe(1)
    expect(await app.models.Store.schema('public').count({ where: { idStore: STORE_B } })).toBe(1)
  })

  it('V0: con el comercio ajeno como activo, el caso de uso exige ser el dueño', async () => {
    const { StoreServicesPublic } = require('@modules/store/infrastructure/services')
    const result = await StoreServicesPublic.delete.execute(STORE_X, OWNER_B)

    expect(result).toMatchObject({ success: false })
    expect(await app.models.Store.schema('public').count({ where: { idStore: STORE_X } })).toBe(1)
  })

  it('V1+V2: el dueño borra su comercio; su cuenta y la de sus empleados siguen, y se limpia todo lo del comercio', async () => {
    // Empleado de X que además es empleado de A; invitación pendiente en X.
    const role = await createRole(STORE_X, 'CAJA-X', { orders: ['read', 'create'] })

    await createActiveEmployee(STORE_X, 'cashier-1', role)
    await app.Membership.schema('public').create({ userId: 'cashier-1', idStore: STORE_X, eId: 'e-x', status: 'ACTIVE' })
    const service = await employeesService(OWNER_X, STORE_X)

    await service.invite({ name: 'Pia', email: 'pia@example.com', idRole: role, channel: 'EMAIL' })

    const result = await deleteStore({}, ctx(OWNER_X, STORE_X))

    expect(result).toMatchObject({ success: true, storesDeleted: 1, usersDeleted: 0 })

    // V1: las cuentas no se borran; el dueño queda sin comercio asignado.
    const owner = await app.models.User.schema('public').findOne({ where: { id: OWNER_X }, raw: true })

    expect(owner).toBeTruthy()
    expect(owner.idStore ?? null).toBeNull()
    expect(await app.models.User.schema('public').count({ where: { id: 'cashier-1' } })).toBe(1)

    // V2: nada del comercio queda en public ni en el tenant.
    const PendingIndex = require('@modules/employees/infrastructure/db/sequelize/models/sequelize-pending-invitation.model').SequelizePendingInvitationModel

    expect(await app.Membership.schema('public').count({ where: { idStore: STORE_X } })).toBe(0)
    expect(await PendingIndex.schema('public').count({ where: { idStore: STORE_X } })).toBe(0)
    const [tables] = await sandbox.db.connect().query(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'tenant_${STORE_X}.%'`)

    expect(tables).toEqual([])

    // El empleado conserva su acceso al otro comercio.
    await expect(app.enforcePolicy(app.M.createOrder, ctx('cashier-1', STORE_A))).resolves.toBeUndefined()
    const { listUserStores } = require('@shared/infrastructure/authorization/access-resolver')

    expect((await listUserStores('cashier-1')).map((s: { idStore: string }) => s.idStore)).not.toContain(STORE_X)
  })
})

describe('Límite de invitaciones (V6)', () => {
  const limited = async (limits: { storePerHour: number, whatsappPerHour: number, personPerHour: number }) => {
    const access = await app.loadAccess(ctx(OWNER_B, STORE_B))

    return new app.EmployeesService({
      access, gateway: fakeGateway, whatsapp: new app.WhatsappSessionsService(access, fakeGateway), email: fakeEmail, limits
    })
  }
  let roleB: string

  beforeAll(async () => { roleB = await createRole(STORE_B, 'CAJA-B', { orders: ['read', 'create'] }) })

  it('reenviar a la misma persona más de lo permitido por hora se rechaza con un mensaje claro', async () => {
    const service = await limited({ storePerHour: 100, whatsappPerHour: 100, personPerHour: 2 })
    const { eId } = await service.invite({ name: 'Rosa', email: 'rosa@example.com', idRole: roleB, channel: 'EMAIL' })

    await service.resend(eId, 'EMAIL')
    await expect(service.resend(eId, 'EMAIL')).rejects.toMatchObject({
      extensions: { code: 'RATE_LIMITED' },
      message: expect.stringContaining('última hora')
    })
  })

  it('el comercio no puede superar su límite por hora (cuenta envíos y reenvíos)', async () => {
    const used = await app.Invitation.schema(app.tenant(STORE_B)).count({ where: { idStore: STORE_B } })
    const service = await limited({ storePerHour: used + 1, whatsappPerHour: 100, personPerHour: 100 })

    await service.invite({ name: 'Uno', email: 'uno-b@example.com', idRole: roleB, channel: 'EMAIL' })
    await expectCode(service.invite({ name: 'Dos', email: 'dos-b@example.com', idRole: roleB, channel: 'EMAIL' }), 'RATE_LIMITED')
    // No se creó nada para el envío rechazado.
    expect(await app.Employee.schema(app.tenant(STORE_B)).count({ where: { eEmail: 'dos-b@example.com' } })).toBe(0)
    expect(await app.Invitation.schema(app.tenant(STORE_B)).count({ where: { idStore: STORE_B } })).toBe(used + 1)
  })

  it('WhatsApp tiene su propio límite (protege el número de un bloqueo) y se revisa antes de preparar el remitente', async () => {
    const employee = await app.Employee.schema(app.tenant(STORE_B)).create({
      idStore: STORE_B, name: 'Wen', eEmail: 'wen@example.com', ePhone: '573001234567', idRole: roleB, status: 'INVITED', eState: 1
    })

    await app.Invitation.schema(app.tenant(STORE_B)).create({
      eId: employee.eId, idStore: STORE_B, tokenHash: 'h-wa-1', channel: 'WHATSAPP', senderType: 'USER', recipient: '573001234567',
      status: 'SENT', expiresAt: new Date(Date.now() + 3600_000), createdBy: OWNER_B
    })
    const service = await limited({ storePerHour: 100, whatsappPerHour: 1, personPerHour: 100 })

    // Sin sesión de WhatsApp lista: si el límite no se revisara primero, el error sería SENDER_NOT_AVAILABLE.
    await expectCode(service.resend(employee.eId, 'WHATSAPP'), 'RATE_LIMITED')
    // El correo sigue disponible.
    await expect(service.resend(employee.eId, 'EMAIL')).resolves.toMatchObject({ channel: 'EMAIL' })
  })

  it('los límites por defecto son 30 por comercio, 15 por WhatsApp y 3 por persona por hora', () => {
    const { invitationLimits } = require('@modules/employees/application/employees.service')

    expect(invitationLimits({})).toEqual({ storePerHour: 30, whatsappPerHour: 15, personPerHour: 3 })
    expect(invitationLimits({ INVITE_LIMIT_STORE_PER_HOUR: '50', INVITE_LIMIT_PERSON_PER_HOUR: '0' })).toMatchObject({ storePerHour: 50, personPerHour: 3 })
  })
})

describe('Transferir la propiedad del comercio (F1)', () => {
  const { StoreOwnershipService } = require('@modules/employees/application/store-ownership.service')
  const makeStore = async (idStore: string, ownerId: string, storeName: string) => {
    await app.models.User.schema('public').create({ id: ownerId, email: `${ownerId}@test.local`, name: ownerId, idStore }).catch(() => undefined)
    await app.models.Store.schema('public').create({
      idStore, id: ownerId, storeName, deliveryTimeMinutes: 0, emailStore: `${ownerId}@test.local`, storePhone: '3000000010'
    })
    const { getTenantName } = require('@shared/utils/tenant.utils')

    await (await sandbox.db.umzug.createUmzugMigrator(getTenantName(idStore))).up()
  }
  const events: Array<{ userId: string, kind: string, reason: string }> = []
  const audit: Array<{ type: string, userId?: string, actorId?: string }> = []
  const okProof = async () => undefined
  const badProof = async () => { throw new Error('bad') }
  const ownership = async (userId: string, idStore: string, proveOwner = okProof) => new StoreOwnershipService({
    access: await app.loadAccess(ctx(userId, idStore)),
    proveOwner,
    events: { publish: async (event: { userId: string, kind: string, reason: string }) => { events.push(event) } },
    audit: { record: async (event: { type: string }) => { audit.push(event) } }
  })
  const owner = async (idStore: string) => (await app.models.Store.schema('public').findOne({ where: { idStore }, raw: true })).id

  describe('validaciones (nada cambia si fallan)', () => {
    const STORE = 'own-val'
    let cashierEId: string
    let roleCaja: string

    beforeAll(async () => {
      await makeStore(STORE, 'own-val-owner', 'Tienda Val')
      roleCaja = await createRole(STORE, 'CAJA', { orders: ['read', 'create'] })
      cashierEId = (await createActiveEmployee(STORE, 'own-val-cashier', roleCaja)).eId
      await createActiveEmployee(STORE, 'own-val-suspended', roleCaja, 'SUSPENDED')
    })

    it('solo el propietario: un gerente o cajero no pasa la política OWNER', async () => {
      await expectCode(app.enforcePolicy(app.M.transferStoreOwnership, ctx('own-val-cashier', STORE)), 'FORBIDDEN')
      await expect(app.enforcePolicy(app.M.transferStoreOwnership, ctx('own-val-owner', STORE))).resolves.toBeUndefined()
      await expectCode((await ownership('own-val-cashier', STORE)).transfer({ eId: cashierEId, confirmStoreName: 'Tienda Val', password: 'x' }), 'FORBIDDEN')
    })

    it('exige escribir el nombre exacto del comercio y confirmar la identidad', async () => {
      const service = await ownership('own-val-owner', STORE)

      await expectCode(service.transfer({ eId: cashierEId, confirmStoreName: 'Otra', password: 'x' }), 'BAD_USER_INPUT')
      await expectCode(service.transfer({ eId: cashierEId, confirmStoreName: 'tienda val' }), 'INVALID_CREDENTIALS')
      await expectCode((await ownership('own-val-owner', STORE, badProof)).transfer({ eId: cashierEId, confirmStoreName: 'Tienda Val', password: 'mala' }), 'INVALID_CREDENTIALS')
      expect(await owner(STORE)).toBe('own-val-owner')
    })

    it('el nuevo dueño debe ser un empleado activo, no uno mismo, y no dueño de otro comercio', async () => {
      const service = await ownership('own-val-owner', STORE)
      const suspended = await app.Employee.schema(app.tenant(STORE)).findOne({ where: { idUser: 'own-val-suspended' } })

      await expectCode(service.transfer({ eId: suspended.eId, confirmStoreName: 'Tienda Val', password: 'x' }), 'BAD_USER_INPUT')
      await expectCode(service.transfer({ eId: 'no-existe', confirmStoreName: 'Tienda Val', password: 'x' }), 'BAD_USER_INPUT')

      // Empleado que ya es dueño de otro comercio.
      await app.models.Store.schema('public').create({ idStore: 'own-val-other', id: 'own-val-cashier', storeName: 'Otra', deliveryTimeMinutes: 0, emailStore: 'otra@test.local', storePhone: '1' })
      await expectCode(service.transfer({ eId: cashierEId, confirmStoreName: 'Tienda Val', password: 'x' }), 'BAD_USER_INPUT')
      await app.models.Store.schema('public').destroy({ where: { idStore: 'own-val-other' } })
      expect(await owner(STORE)).toBe('own-val-owner')
    })

    it('el dueño anterior no puede quedarse con SUPERADMIN (reservado al dueño)', async () => {
      const superadmin = await app.models.Role.schema(app.tenant(STORE)).findOne({ where: { name: 'SUPERADMIN' } })

      await expectCode((await ownership('own-val-owner', STORE)).transfer({ eId: cashierEId, previousOwnerRole: superadmin.idRole, confirmStoreName: 'Tienda Val', password: 'x' }), 'ROLE_NOT_ASSIGNABLE')
      expect(await owner(STORE)).toBe('own-val-owner')
    })

    it('si algo falla a mitad de la transferencia, no cambia nada (todo o nada)', async () => {
      const membership = require('@modules/employees/infrastructure/db/sequelize/models/sequelize-store-membership.model').SequelizeStoreMembershipModel
      const spy = jest.spyOn(membership, 'schema').mockReturnValue({
        findOne: async () => { throw new Error('fallo simulado') },
        create: async () => { throw new Error('fallo simulado') },
        destroy: async () => { throw new Error('fallo simulado') }
      } as never)

      try {
        await expect((await ownership('own-val-owner', STORE)).transfer({ eId: cashierEId, confirmStoreName: 'Tienda Val', password: 'x' })).rejects.toThrow('fallo simulado')
      } finally {
        spy.mockRestore()
      }
      expect(await owner(STORE)).toBe('own-val-owner')
      const cashier = await app.Employee.schema(app.tenant(STORE)).findOne({ where: { eId: cashierEId } })

      expect(cashier.idRole).toBe(roleCaja)
      const newOwnerUser = await app.models.User.schema('public').findOne({ where: { id: 'own-val-cashier' }, raw: true })

      expect(newOwnerUser.idStore ?? null).toBeNull()
    })
  })

  it('transfiere y el dueño anterior se queda como empleado con el rol elegido', async () => {
    const STORE = 'own-keep'

    await makeStore(STORE, 'own-keep-owner', 'Tienda Keep')
    const roleCaja = await createRole(STORE, 'CAJA', { orders: ['read', 'create'] })
    const roleGerente = await createRole(STORE, 'GERENTE', { orders: ['read', 'create', 'update', 'cancel'], employees: ['read'] })
    const target = await createActiveEmployee(STORE, 'own-keep-next', roleCaja)

    events.length = 0; audit.length = 0

    const result = await (await ownership('own-keep-owner', STORE)).transfer({
      eId: target.eId, previousOwnerRole: roleGerente, confirmStoreName: 'Tienda Keep', password: 'x'
    })

    expect(result).toMatchObject({ success: true, idStore: STORE, newOwner: { userId: 'own-keep-next' }, previousOwnerKeepsAccess: true })

    // Propiedad: tabla pública + correo del comercio.
    const store = await app.models.Store.schema('public').findOne({ where: { idStore: STORE }, raw: true })

    expect(store).toMatchObject({ id: 'own-keep-next', emailStore: 'own-keep-next@test.local' })

    // Permisos: el nuevo dueño tiene acceso total (puede borrar el comercio); el anterior ya no.
    await expect(app.enforcePolicy(app.M.deleteStore, ctx('own-keep-next', STORE))).resolves.toBeUndefined()
    await expectCode(app.enforcePolicy(app.M.deleteStore, ctx('own-keep-owner', STORE)), 'FORBIDDEN')
    // El anterior trabaja con el rol GERENTE: puede anular ventas, pero no administrar roles.
    await expect(app.enforcePolicy(app.M.cancelUnpaidSaleOrder, ctx('own-keep-owner', STORE))).resolves.toBeUndefined()
    const previousAccess = await app.loadAccess(ctx('own-keep-owner', STORE))

    expect(previousAccess).toMatchObject({ isOwner: false, role: { name: 'GERENTE' } })

    // Cuentas y "mis comercios".
    const users = app.models.User.schema('public')

    expect((await users.findOne({ where: { id: 'own-keep-next' }, raw: true })).idStore).toBe(STORE)
    expect((await users.findOne({ where: { id: 'own-keep-owner' }, raw: true })).idStore ?? null).toBeNull()
    const { listUserStores } = require('@shared/infrastructure/authorization/access-resolver')

    expect(await listUserStores('own-keep-next')).toEqual([expect.objectContaining({ idStore: STORE, isOwner: true, roleName: null })])
    expect(await listUserStores('own-keep-owner')).toEqual([expect.objectContaining({ idStore: STORE, isOwner: false, roleName: 'GERENTE' })])

    // Aviso en tiempo real a ambos y auditoría.
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ userId: 'own-keep-next', kind: 'CHANGED', reason: 'OWNERSHIP_TRANSFERRED' }),
      expect.objectContaining({ userId: 'own-keep-owner', kind: 'CHANGED', reason: 'OWNERSHIP_TRANSFERRED' })
    ]))
    expect(audit).toEqual([expect.objectContaining({ type: 'STORE_OWNERSHIP_TRANSFERRED', userId: 'own-keep-next', actorId: 'own-keep-owner' })])

    // El nuevo dueño no puede ser suspendido ni modificado por el anterior (ahora gerente).
    const asManager = await employeesService('own-keep-owner', STORE)

    await expect(asManager.setStatus([target.eId], 'SUSPENDED')).rejects.toBeTruthy()
  })

  it('transfiere y el dueño anterior queda sin acceso al comercio', async () => {
    const STORE = 'own-out'

    await makeStore(STORE, 'own-out-owner', 'Tienda Out')
    const roleCaja = await createRole(STORE, 'CAJA', { orders: ['read', 'create'] })
    const target = await createActiveEmployee(STORE, 'own-out-next', roleCaja)

    events.length = 0

    const result = await (await ownership('own-out-owner', STORE)).transfer({ eId: target.eId, confirmStoreName: '  tienda out ', password: 'x' })

    expect(result).toMatchObject({ success: true, previousOwnerKeepsAccess: false })

    expect(await app.loadAccess(ctx('own-out-owner', STORE))).toBeNull()
    await expectCode(app.enforcePolicy(app.M.createOrder, ctx('own-out-owner', STORE)), 'TENANT_ACCESS_DENIED')
    await expect(app.enforcePolicy(app.M.createOrder, ctx('own-out-next', STORE))).resolves.toBeUndefined()
    const { listUserStores } = require('@shared/infrastructure/authorization/access-resolver')

    expect(await listUserStores('own-out-owner')).toEqual([])
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ userId: 'own-out-owner', kind: 'REVOKED', reason: 'OWNERSHIP_TRANSFERRED' })
    ]))

    // El nuevo dueño puede devolverle el acceso invitándolo de nuevo como empleado normal.
    const asNewOwner = await employeesService('own-out-next', STORE)

    await expect(asNewOwner.invite({ name: 'Ex dueño', email: 'own-out-owner@test.local', idRole: roleCaja, channel: 'EMAIL' })).resolves.toMatchObject({ eId: expect.any(String) })
  })

  it('por GraphQL: exige ser el dueño y una contraseña real de su cuenta', async () => {
    const STORE = 'own-gql'

    await makeStore(STORE, 'own-gql-owner', 'Tienda GQL')
    const roleCaja = await createRole(STORE, 'CAJA', { orders: ['read', 'create'] })
    const target = await createActiveEmployee(STORE, 'own-gql-next', roleCaja)
    const { employeesResolvers } = require('@modules/employees/interfaces/graphql/resolvers/employees.resolver')
    const resolverCtx = (userId: string) => ({ ...ctx(userId, STORE), pubsub: { publish: async () => undefined } })
    const input = { eId: target.eId, confirmStoreName: 'Tienda GQL', password: 'no-es-la-clave' }

    await expectCode(employeesResolvers.Mutation.transferStoreOwnership({}, { input }, resolverCtx('own-gql-next')), 'FORBIDDEN')
    await expectCode(employeesResolvers.Mutation.transferStoreOwnership({}, { input }, resolverCtx('own-gql-owner')), 'INVALID_CREDENTIALS')
    expect(await owner(STORE)).toBe('own-gql-owner')
  })
})

describe('Auditoría de acciones sobre empleados (F3)', () => {
  const STORE = 'audit-store'
  const OWNER = 'audit-owner'
  let roleCaja: string
  let roleGerente: string
  const realAudit = () => require('@modules/auth/infrastructure/services/security-audit.service').securityAudit
  const audited = async (userId: string, now?: () => Date) => {
    const access = await app.loadAccess(ctx(userId, STORE))

    return new app.EmployeesService({ access, gateway: fakeGateway, whatsapp: new app.WhatsappSessionsService(access, fakeGateway), email: fakeEmail, audit: realAudit(), now })
  }
  const { listEmployeeActivity } = require('@modules/employees/application/employee-activity')

  beforeAll(async () => {
    await app.models.User.schema('public').create({ id: OWNER, email: 'audit-owner@test.local', name: 'Dueña Auditoría', idStore: STORE })
    await app.models.Store.schema('public').create({ idStore: STORE, id: OWNER, storeName: 'Tienda Audit', deliveryTimeMinutes: 0, emailStore: 'audit-owner@test.local', storePhone: '3000000011' })
    const { getTenantName } = require('@shared/utils/tenant.utils')

    await (await sandbox.db.umzug.createUmzugMigrator(getTenantName(STORE))).up()
    roleCaja = await createRole(STORE, 'CAJA', { orders: ['read', 'create'] })
    roleGerente = await createRole(STORE, 'GERENTE', { orders: ['read', 'create', 'update'], employees: ['read'] })
  })

  it('registra el ciclo completo de un empleado: quién, qué, a quién y cuándo', async () => {
    const service = await audited(OWNER)
    const { eId } = await service.invite({ name: 'Lía', email: 'lia@example.com', idRole: roleCaja, channel: 'EMAIL' })

    await service.resend(eId, 'EMAIL')
    const token = tokenFrom(sentEmails.at(-1)!.html)

    await new app.InvitationAcceptanceService(fakeHasher, undefined, undefined, realAudit()).accept(token, { password: 'secreta123' })
    await service.updateRole(eId, roleGerente)
    await service.setStatus([eId], 'SUSPENDED')
    await service.setStatus([eId], 'ACTIVE')
    await service.remove([eId])

    const { data, total } = await listEmployeeActivity(STORE, { eId })

    expect(total).toBe(7)
    expect([...data.map((item: { type: string }) => item.type)].sort()).toEqual([
      'EMPLOYEE_INVITATION_ACCEPTED',
      'EMPLOYEE_INVITATION_RESENT',
      'EMPLOYEE_INVITED',
      'EMPLOYEE_REACTIVATED',
      'EMPLOYEE_REMOVED',
      'EMPLOYEE_ROLE_CHANGED',
      'EMPLOYEE_SUSPENDED'
    ])
    // Más reciente primero (acciones en el mismo milisegundo pueden empatar).
    const times = data.map((item: { at: Date }) => item.at.getTime())

    expect(times).toEqual([...times].sort((a, b) => b - a))
    const roleChange = data.find((item: { type: string }) => item.type === 'EMPLOYEE_ROLE_CHANGED')

    expect(roleChange).toMatchObject({ actorName: 'Dueña Auditoría', employeeName: 'Lía', employeeEmail: 'lia@example.com', details: { from: 'CAJA', to: 'GERENTE' } })
    const accepted = data.find((item: { type: string }) => item.type === 'EMPLOYEE_INVITATION_ACCEPTED')

    expect(accepted).toMatchObject({ details: { channel: 'EMAIL', method: 'link' } })
    expect(data.find((item: { type: string }) => item.type === 'EMPLOYEE_INVITED')).toMatchObject({ details: { role: 'CAJA', channel: 'EMAIL', delivery: 'SENT' } })
  })

  it('nunca guarda enlaces, tokens ni contraseñas en la auditoría', async () => {
    const { SequelizeSecurityEventModel } = require('@modules/auth/infrastructure/db/sequelize/models/sequelize-session-audit.models')
    const rows = await SequelizeSecurityEventModel.schema('public').findAll({ where: { idStore: STORE }, raw: true })
    const text = JSON.stringify(rows)

    expect(text).not.toMatch(/invitation\/|secreta123|token|https?:\/\//i)
  })

  it('el historial del comercio no muestra acciones de otro comercio', async () => {
    const service = await employeesService(OWNER_A, STORE_A)

    await service.invite({ name: 'Ajeno', email: 'ajeno-audit@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const { data } = await listEmployeeActivity(STORE, { max: 100 })

    expect(data.some((item: { employeeEmail: string | null }) => item.employeeEmail === 'ajeno-audit@example.com')).toBe(false)
  })

  it('pagina el historial (lo más reciente primero)', async () => {
    const first = await listEmployeeActivity(STORE, { max: 3, page: 1 })
    const second = await listEmployeeActivity(STORE, { max: 3, page: 2 })

    expect(first.data).toHaveLength(3)
    expect(second.data[0].at.getTime()).toBeLessThanOrEqual(first.data[2].at.getTime())
    expect(first.total).toBe(second.total)
  })

  it('si la auditoría falla, la acción igual se completa', async () => {
    const access = await app.loadAccess(ctx(OWNER, STORE))
    const service = new app.EmployeesService({
      access, gateway: fakeGateway, whatsapp: new app.WhatsappSessionsService(access, fakeGateway), email: fakeEmail,
      audit: { record: async () => { throw new Error('auditoría caída') } }
    })

    await expect(service.invite({ name: 'Sin audit', email: 'sin-audit@example.com', idRole: roleCaja, channel: 'EMAIL' })).resolves.toMatchObject({ eId: expect.any(String) })
  })

  it('el perfil y las acciones del empleado se limitan al comercio y al actor', async () => {
    const { employeesResolvers } = require('@modules/employees/interfaces/graphql/resolvers/employees.resolver')
    const owner = await audited(OWNER)
    const ownerRow = (await owner.list({})).data.find(row => row.isOwner)!
    const context = { ...ctx(OWNER, STORE), access: await app.loadAccess(ctx(OWNER, STORE)) }
    const otherContext = { ...ctx(OWNER_A, STORE_A), access: await app.loadAccess(ctx(OWNER_A, STORE_A)) }
    const invited = await owner.invite({ name: 'Ficha', email: 'ficha-audit@example.com', idRole: roleCaja, channel: 'EMAIL' })

    expect(await employeesResolvers.Query.employee(null, { eId: invited.eId }, context)).toMatchObject({
      name: 'Ficha', status: 'INVITED', role: { name: 'CAJA' }
    })
    expect(await employeesResolvers.Query.employee(null, { eId: invited.eId }, otherContext)).toBeNull()

    const subject = await employeesResolvers.Query.employeeActivity(null, { eId: invited.eId }, context)

    expect(subject.data).toEqual([expect.objectContaining({ type: 'EMPLOYEE_INVITED', employeeName: 'Ficha' })])
    expect(await employeesResolvers.Query.employeeActivity(null, { eId: invited.eId, performedBy: true }, context))
      .toEqual({ data: [], total: 0 })

    const performed = await employeesResolvers.Query.employeeActivity(null, { eId: ownerRow.eId, performedBy: true }, context)

    expect(performed.data).toEqual(expect.arrayContaining([expect.objectContaining({ eId: invited.eId, actorName: 'Dueña Auditoría' })]))
    expect(performed.data.every((event: { actorName: string }) => event.actorName === 'Dueña Auditoría')).toBe(true)
    await expectCode(employeesResolvers.Query.employeeActivity(null, { eId: ownerRow.eId, performedBy: true }, otherContext), 'EMPLOYEE_NOT_FOUND')
  })

  it('las estadísticas de ventas respetan el comercio y el alcance de lectura de ventas', async () => {
    const { employeesResolvers } = require('@modules/employees/interfaces/graphql/resolvers/employees.resolver')
    const managerAccess = await app.loadAccess(ctx('manager-1', STORE_A))
    const manager = await employeesService('manager-1', STORE_A)
    const [ownedRow] = (await manager.list({ search: 'manager-1@test.local' })).data
    const [foreignRow] = (await manager.list({ search: 'cashier-1@test.local' })).data
    const context = { ...ctx('manager-1', STORE_A), access: managerAccess }

    await expectCode(employeesResolvers.Query.employeeSalesAnalytics(null, { eId: foreignRow.eId, days: 7 }, context), 'FORBIDDEN')
    await expect(employeesResolvers.Query.employeeSalesAnalytics(null, { eId: ownedRow.eId, days: 7 }, context))
      .resolves.toMatchObject({ available: true, refunds: null })
    await expectCode(employeesResolvers.Query.employeeSalesAnalytics(null, { eId: ownedRow.eId, days: 91 }, context), 'BAD_USER_INPUT')
    await expectCode(employeesResolvers.Query.employeeCashSessions(null, { eId: ownedRow.eId }, context), 'FORBIDDEN')

    const ownerAccess = await app.loadAccess(ctx(OWNER, STORE))

    await expectCode(employeesResolvers.Query.employeeSalesAnalytics(null, { eId: ownedRow.eId, days: 7 },
      { ...ctx(OWNER, STORE), access: ownerAccess }), 'EMPLOYEE_NOT_FOUND')
    await expectCode(employeesResolvers.Query.employeeCashSession(null, { eId: ownedRow.eId, sessionId: 'turno' },
      { ...ctx(OWNER, STORE), access: ownerAccess }), 'EMPLOYEE_NOT_FOUND')
  })

  it('solo quien puede ver empleados accede al historial', async () => {
    await createActiveEmployee(STORE, 'audit-cashier', roleCaja)
    await expectCode(app.enforcePolicy(app.Q.employeeActivity, ctx('audit-cashier', STORE)), 'FORBIDDEN')
    await expectCode(app.enforcePolicy(app.Q.employee, ctx('audit-cashier', STORE)), 'FORBIDDEN')
    await expect(app.enforcePolicy(app.Q.employeeActivity, ctx(OWNER, STORE))).resolves.toBeUndefined()
    await expectCode(app.enforcePolicy(app.Q.employeeActivity, ctx(null, STORE)), 'UNAUTHENTICATED')
  })
})

/**
 * FV-04…FV-07 (formal/models/employees/invitations.tla.ts). Invitar, reenviar, revocar y aceptar no comparten una
 * transacción: cada prueba reproduce la intercalación exacta del contraejemplo del modelo, metiendo la otra petición
 * en el punto donde el código espera (el envío al proveedor o una lectura previa a una escritura).
 */
describe('Invitaciones: intercalaciones entre invitar, reenviar, revocar y aceptar', () => {
  const acceptance = () => new app.InvitationAcceptanceService(fakeHasher)
  // Límites propios: el comercio compartido de la suite ya agotó los 30 envíos por hora y aquí no se prueban.
  const racing = async () => {
    const access = await app.loadAccess(ctx(OWNER_A, STORE_A))

    return new app.EmployeesService({
      access, gateway: fakeGateway, whatsapp: new app.WhatsappSessionsService(access, fakeGateway), email: fakeEmail,
      limits: { storePerHour: 10_000, whatsappPerHour: 10_000, personPerHour: 10_000 }
    })
  }
  const employeeOf = async (email: string) => await app.Employee.schema(app.tenant(STORE_A)).findOne({ where: { eEmail: email } })
  const invitationsOf = async (eId: string) => (await app.Invitation.schema(app.tenant(STORE_A)).findAll({ where: { eId }, order: [['createdAt', 'ASC']], raw: true })) as Array<{ status: string }>
  const live = (rows: Array<{ status: string }>) => rows.filter(row => ['PENDING', 'SENT', 'FAILED'].includes(row.status))
  /** Ejecuta `during` mientras el proveedor de correo «tarda» en responder el siguiente envío. */
  const whileSending = (during: (input: { to: string, html: string }) => Promise<void>) =>
    jest.spyOn(fakeEmail, 'send').mockImplementationOnce(async input => { sentEmails.push(input); await during(input) })

  it('FV-04: si el WhatsApp del remitente no está conectado, no queda un empleado «invitado» sin invitación', async () => {
    const owner = await racing()
    const session = await app.WhatsappSession.schema(app.tenant(STORE_A)).findOne({ where: { scope: 'USER', ownerUserId: OWNER_A } })
    // Sin sesión vinculada el remitente tampoco está disponible: la prueba no depende de las anteriores.
    const key = session?.remoteSessionId as string | undefined
    const before = key ? gatewayState.get(key) : undefined

    if (key) gatewayState.set(key, 'disconnected')
    try {
      await expectCode(
        owner.invite({ name: 'Sin Remitente', email: 'fv04@example.com', phone: '3009990004', idRole: roleCashier, channel: 'WHATSAPP', sender: 'USER' }),
        'SENDER_NOT_AVAILABLE'
      )
    } finally {
      if (key && before === undefined) gatewayState.delete(key)
      else if (key && before !== undefined) gatewayState.set(key, before)
    }
    expect(await employeeOf('fv04@example.com')).toBeNull()
  })

  it('FV-05: revocar mientras el envío está en curso deja la invitación revocada (no vuelve a «enviada»)', async () => {
    const owner = await racing()
    const spy = whileSending(async () => {
      const employee = await employeeOf('fv05a@example.com')

      await expect((await racing()).revokeInvitation(employee.eId)).resolves.toBe(true)
    })
    const { eId, delivery } = await owner.invite({ name: 'Revocada En Vuelo', email: 'fv05a@example.com', idRole: roleCashier, channel: 'EMAIL' })

    spy.mockRestore()
    expect((await invitationsOf(eId)).map(row => row.status)).toEqual(['REVOKED'])
    expect(delivery.status).toBe('REVOKED')
    await expectCode(acceptance().accept(decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1]), { password: 'secreta123' }), 'INVITATION_INVALID')
  })

  it('FV-05: aceptar mientras el envío está en curso conserva la invitación aceptada y el reintento del invitado', async () => {
    const owner = await racing()
    let token = ''
    const spy = whileSending(async input => {
      token = tokenFrom(input.html)
      await expect(acceptance().accept(token, { password: 'secreta123', name: 'Rápida' })).resolves.toMatchObject({ success: true })
    })
    const { eId } = await owner.invite({ name: 'Aceptada En Vuelo', email: 'fv05b@example.com', idRole: roleCashier, channel: 'EMAIL' })

    spy.mockRestore()
    expect((await invitationsOf(eId)).map(row => row.status)).toEqual(['ACCEPTED'])
    expect((await employeeOf('fv05b@example.com')).status).toBe('ACTIVE')
    // El reintento del mismo invitado (respuesta perdida) sigue devolviendo éxito.
    await expect(acceptance().accept(token, { password: 'secreta123' })).resolves.toMatchObject({ success: true })
  })

  it('FV-06: si el invitado acepta entre la lectura y la escritura de la revocación, la revocación falla y no lo desactiva', async () => {
    const owner = await racing()
    const { eId, delivery } = await owner.invite({ name: 'Carrera', email: 'fv06@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const token = decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1])
    const original = app.Employee.findOne
    let fired = false
    // La revocación ya leyó al empleado como INVITED; antes de su primera escritura el invitado acepta.
    const spy = jest.spyOn(app.Employee, 'findOne').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      const found = await original.apply(this, args)

      if (!fired) {
        fired = true
        await expect(acceptance().accept(token, { password: 'secreta123' })).resolves.toMatchObject({ success: true })
      }

      return found
    })
    let outcome: unknown

    try { outcome = await owner.revokeInvitation(eId) } catch (error) { outcome = error } finally { spy.mockRestore() }
    expect(outcome).toMatchObject({ extensions: expect.objectContaining({ code: 'EMPLOYEE_ALREADY_ACTIVE' }) })
    expect((await employeeOf('fv06@example.com')).status).toBe('ACTIVE')
    expect((await invitationsOf(eId)).map(row => row.status)).toEqual(['ACCEPTED'])
  })

  it('FV-06: si el comercio revoca entre la validación y la activación, nadie queda activo y el token no sirve', async () => {
    const owner = await racing()
    const { eId, delivery } = await owner.invite({ name: 'Carrera Inversa', email: 'fv06b@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const token = decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1])
    // La aceptación ya validó la invitación; antes de consumir el token el comercio la revoca.
    const originalHash = fakeHasher.hash
    const spy = jest.spyOn(fakeHasher, 'hash').mockImplementationOnce(async value => {
      await expect(owner.revokeInvitation(eId)).resolves.toBe(true)

      return await originalHash(value)
    })
    let outcome: unknown

    try { outcome = await acceptance().accept(token, { password: 'secreta123' }) } catch (error) { outcome = error } finally { spy.mockRestore() }
    expect(outcome).not.toMatchObject({ success: true })
    expect((await employeeOf('fv06b@example.com')).status).toBe('REVOKED')
    expect(live(await invitationsOf(eId))).toEqual([])
  })

  it('FV-06: revocar y volver a invitar mientras se acepta el enlace viejo no activa a nadie con ese enlace', async () => {
    const owner = await racing()
    const first = await owner.invite({ name: 'Enlace Viejo', email: 'fv06c@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const oldToken = decodeURIComponent(first.delivery.inviteUrl.split('/invitation/')[1])
    const originalHash = fakeHasher.hash
    // La aceptación ya validó el enlace viejo; antes de escribir, el comercio lo revoca e invita de nuevo.
    const spy = jest.spyOn(fakeHasher, 'hash').mockImplementationOnce(async value => {
      await owner.revokeInvitation(first.eId)
      await owner.invite({ name: 'Enlace Viejo', email: 'fv06c@example.com', idRole: roleCashier, channel: 'EMAIL' })

      return await originalHash(value)
    })
    let outcome: unknown

    try { outcome = await acceptance().accept(oldToken, { password: 'secreta123' }) } catch (error) { outcome = error } finally { spy.mockRestore() }
    expect(outcome).toMatchObject({ extensions: expect.objectContaining({ code: 'INVITATION_INVALID' }) })
    // Sigue invitado, sin cuenta asociada, y solo vale el enlace nuevo.
    expect(await employeeOf('fv06c@example.com')).toMatchObject({ status: 'INVITED', idUser: null })
    expect((await invitationsOf(first.eId)).map(row => row.status)).toEqual(['REVOKED', 'SENT'])
  })

  it('FV-07: dos reenvíos concurrentes dejan un solo enlace vigente', async () => {
    const owner = await racing()
    const { eId } = await owner.invite({ name: 'Doble Clic', email: 'fv07@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const original = app.Invitation.create
    let fired = false
    // El primer reenvío ya revocó las anteriores; antes de crear la suya, el segundo reenvío se completa.
    const spy = jest.spyOn(app.Invitation, 'create').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      if (!fired) {
        fired = true
        await (await racing()).resend(eId, 'EMAIL')
      }

      return await original.apply(this, args)
    })

    try { await owner.resend(eId, 'EMAIL') } finally { spy.mockRestore() }
    expect(live(await invitationsOf(eId))).toHaveLength(1)
  })

  /**
   * Espía `Invitation.create`: fija `createdAt`/`idInvitation` por orden de llamada (0 = el envío de fuera) y cuela
   * `during` justo antes o justo después del INSERT del envío de fuera.
   */
  const interleaveCreate = (forced: Array<Record<string, unknown>>, at: 'before' | 'after', during: () => Promise<void>) => {
    const original = app.Invitation.create
    let calls = 0

    return jest.spyOn(app.Invitation, 'create').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      const index = calls++
      const values = { ...(args[0] as Record<string, unknown>), ...(forced[index] ?? {}) }

      if (index === 0 && at === 'before') await during()
      const created = await original.apply(this, [values, ...args.slice(1)])

      if (index === 0 && at === 'after') await during()

      return created
    })
  }
  const rowsOf = async (eId: string) => (await app.Invitation.schema(app.tenant(STORE_A)).findAll({
    where: { eId }, order: [['createdAt', 'ASC'], ['idInvitation', 'ASC']], raw: true
  })) as Array<{ status: string, idInvitation: string }>
  const later = (seconds: number) => new Date(Date.now() + seconds * 1000)

  it('FV-07: de dos reenvíos concurrentes sobrevive el enlace más nuevo', async () => {
    const owner = await racing()
    const { eId } = await owner.invite({ name: 'Más Nuevo', email: 'fv07b@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const emails = sentEmails.length
    // El de fuera ya revocó las anteriores; el otro reenvío se completa y después el de fuera crea la suya (más nueva).
    const spy = interleaveCreate([{ createdAt: later(20) }, { createdAt: later(10) }], 'before', async () => { await (await racing()).resend(eId, 'EMAIL') })
    let delivery: { status: string } | undefined

    try { delivery = await owner.resend(eId, 'EMAIL') } finally { spy.mockRestore() }
    expect((await rowsOf(eId)).map(row => row.status)).toEqual(['REVOKED', 'REVOKED', 'SENT'])
    expect(delivery?.status).toBe('SENT')
    expect(sentEmails.length - emails).toBe(2)
  })

  it('FV-07/H3: el reenvío cuyo enlace quedó revocado por otro más nuevo no llama al proveedor ni revoca al ganador', async () => {
    const owner = await racing()
    const { eId } = await owner.invite({ name: 'Perdedor', email: 'fv07c@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const emails = sentEmails.length
    // El de fuera ya insertó su invitación; antes de su siguiente sentencia el otro reenvío (más nuevo) se completa.
    const spy = interleaveCreate([{ createdAt: later(10) }, { createdAt: later(20) }], 'after', async () => { await (await racing()).resend(eId, 'EMAIL') })
    let delivery: { status: string } | undefined

    try { delivery = await owner.resend(eId, 'EMAIL') } finally { spy.mockRestore() }
    expect((await rowsOf(eId)).map(row => row.status)).toEqual(['REVOKED', 'REVOKED', 'SENT'])
    expect(delivery?.status).toBe('REVOKED')
    expect(sentEmails.length - emails).toBe(1)
  })

  it('FV-07/H3: un INSERT retrasado (más viejo que un enlace ya enviado) se retira solo y no se envía', async () => {
    const owner = await racing()
    const { eId } = await owner.invite({ name: 'Retrasado', email: 'fv07d@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const emails = sentEmails.length
    // El otro reenvío se completa entero antes de que aterrice el INSERT del de fuera, que lleva una fecha anterior.
    const spy = interleaveCreate([{ createdAt: later(10) }, { createdAt: later(20) }], 'before', async () => { await (await racing()).resend(eId, 'EMAIL') })
    let delivery: { status: string } | undefined

    try { delivery = await owner.resend(eId, 'EMAIL') } finally { spy.mockRestore() }
    expect((await rowsOf(eId)).map(row => row.status)).toEqual(['REVOKED', 'REVOKED', 'SENT'])
    expect(delivery?.status).toBe('REVOKED')
    expect(sentEmails.length - emails).toBe(1)
  })

  it.each([
    { caso: 'el de fuera tiene el id menor: se retira y no se envía', outer: '00000000-0000-4000-8000-0000000007a1', inner: '00000000-0000-4000-8000-0000000007a2', email: 'fv07e@example.com', sent: 1 },
    { caso: 'el de fuera tiene el id mayor: revoca al otro', outer: '00000000-0000-4000-8000-0000000007b2', inner: '00000000-0000-4000-8000-0000000007b1', email: 'fv07f@example.com', sent: 2 }
  ])('FV-07/H4: con el mismo createdAt sobrevive exactamente uno, el de id mayor ($caso)', async ({ outer, inner, email, sent }) => {
    const owner = await racing()
    const { eId } = await owner.invite({ name: 'Empate', email, idRole: roleCashier, channel: 'EMAIL' })
    const emails = sentEmails.length
    const createdAt = later(10)
    const spy = interleaveCreate([{ createdAt, idInvitation: outer }, { createdAt, idInvitation: inner }], 'before', async () => { await (await racing()).resend(eId, 'EMAIL') })

    try { await owner.resend(eId, 'EMAIL') } finally { spy.mockRestore() }
    const alive = live(await rowsOf(eId)) as Array<{ status: string, idInvitation: string }>

    expect(alive.map(row => row.idInvitation)).toEqual([outer > inner ? outer : inner])
    expect(sentEmails.length - emails).toBe(sent)
  })

  it('H2: si el invitado acepta entre la lectura y la escritura de una nueva invitación, no vuelve a «invitado» ni cambia de rol', async () => {
    const owner = await racing()
    const { eId, delivery } = await owner.invite({ name: 'Ya Aceptó', email: 'h2@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const token = decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1])
    const emails = sentEmails.length
    const original = app.Employee.findOne
    let fired = false
    // La nueva invitación ya leyó al empleado como INVITED; antes de su escritura el invitado acepta.
    const spy = jest.spyOn(app.Employee, 'findOne').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      const found = await original.apply(this, args)

      if (!fired) {
        fired = true
        await expect(acceptance().accept(token, { password: 'secreta123' })).resolves.toMatchObject({ success: true })
      }

      return found
    })
    let outcome: unknown

    try {
      outcome = await owner.invite({ name: 'Otro Nombre', email: 'h2@example.com', idRole: roleManager, channel: 'EMAIL' })
    } catch (error) { outcome = error } finally { spy.mockRestore() }
    expect(outcome).toMatchObject({ extensions: expect.objectContaining({ code: 'EMPLOYEE_ALREADY_ACTIVE' }) })
    expect(await employeeOf('h2@example.com')).toMatchObject({ status: 'ACTIVE', idRole: roleCashier, name: 'Ya Aceptó' })
    expect((await employeeOf('h2@example.com')).idUser).toBeTruthy()
    expect((await invitationsOf(eId)).map(row => row.status)).toEqual(['ACCEPTED'])
    expect(sentEmails.length).toBe(emails)
  })

  it('H1: si consumir el token falla, el empleado no queda activo y el mismo enlace sigue sirviendo', async () => {
    const owner = await racing()
    const { eId, delivery } = await owner.invite({ name: 'Token Ocupado', email: 'h1@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const token = decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1])
    const spy = jest.spyOn(app.Invitation, 'update').mockImplementationOnce(async () => { throw new Error('SQLITE_BUSY: database is locked') })

    try {
      await expect(acceptance().accept(token, { password: 'secreta123' })).rejects.toThrow('SQLITE_BUSY')
    } finally { spy.mockRestore() }
    expect(await employeeOf('h1@example.com')).toMatchObject({ status: 'INVITED', idUser: null, acceptedAt: null })
    expect((await invitationsOf(eId)).map(row => row.status)).toEqual(['SENT'])
    await expect(acceptance().accept(token, { password: 'secreta123' })).resolves.toMatchObject({ success: true })
    expect((await employeeOf('h1@example.com')).status).toBe('ACTIVE')
  })

  const PendingIndex = () => require('@modules/employees/infrastructure/db/sequelize/models/sequelize-pending-invitation.model').SequelizePendingInvitationModel.schema('public')
  /** Cuela `during` justo después de la primera lectura del empleado (la de `resend`), antes de sus escrituras. */
  const afterFirstEmployeeRead = (during: () => Promise<void>) => {
    const original = app.Employee.findOne
    let fired = false

    return jest.spyOn(app.Employee, 'findOne').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      const found = await original.apply(this, args)

      if (!fired) {
        fired = true
        await during()
      }

      return found
    })
  }

  it('H6: si el invitado acepta el enlace anterior entre la lectura del reenvío y su invitación nueva, no se envía un enlace muerto', async () => {
    const owner = await racing()
    const first = await owner.invite({ name: 'Aceptó Antes', email: 'h6@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const token = decodeURIComponent(first.delivery.inviteUrl.split('/invitation/')[1])
    const emails = sentEmails.length
    const spy = afterFirstEmployeeRead(async () => {
      await expect(acceptance().accept(token, { password: 'secreta123' })).resolves.toMatchObject({ success: true })
    })
    let delivery: { status: string } | undefined

    try { delivery = await owner.resend(first.eId, 'EMAIL') } finally { spy.mockRestore() }
    expect(delivery?.status).toBe('ACCEPTED')
    expect(sentEmails.length).toBe(emails)
    expect((await rowsOf(first.eId)).map(row => row.status)).toEqual(['ACCEPTED', 'REVOKED'])
    expect(await PendingIndex().count({ where: { eId: first.eId } })).toBe(0)
    expect((await employeeOf('h6@example.com')).status).toBe('ACTIVE')
  })

  it('H6: si el comercio revoca entre la lectura del reenvío y su invitación nueva, no queda un enlace vivo para un empleado revocado', async () => {
    const owner = await racing()
    const first = await owner.invite({ name: 'Revocado Antes', email: 'h6b@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const emails = sentEmails.length
    const spy = afterFirstEmployeeRead(async () => {
      await expect((await racing()).revokeInvitation(first.eId)).resolves.toBe(true)
    })
    let delivery: { status: string } | undefined

    try { delivery = await owner.resend(first.eId, 'EMAIL') } finally { spy.mockRestore() }
    expect(delivery?.status).toBe('REVOKED')
    expect(sentEmails.length).toBe(emails)
    expect(live(await rowsOf(first.eId))).toEqual([])
    expect(await PendingIndex().count({ where: { eId: first.eId } })).toBe(0)
    expect((await employeeOf('h6b@example.com')).status).toBe('REVOKED')
  })

  it('H6: una aceptación en curso con el enlace anterior (empleado reclamado, token sin consumir) no retira el enlace nuevo', async () => {
    const owner = await racing()
    const first = await owner.invite({ name: 'Reclamo En Curso', email: 'h6c@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const token = decodeURIComponent(first.delivery.inviteUrl.split('/invitation/')[1])
    const emails = sentEmails.length
    const originalUpdate = app.Invitation.update
    let release: () => void = () => undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    let reached: () => void = () => undefined
    const claimed = new Promise<void>(resolve => { reached = resolve })
    let accepting: Promise<unknown> = Promise.resolve()
    let updateSpy: jest.SpyInstance | undefined
    // El reenvío ya leyó al empleado como INVITED; la aceptación reclama al empleado y se detiene antes de consumir su token.
    const readSpy = afterFirstEmployeeRead(async () => {
      updateSpy = jest.spyOn(app.Invitation, 'update').mockImplementationOnce(async function (this: unknown, ...args: unknown[]) {
        reached()
        await gate

        return await originalUpdate.apply(this, args)
      })
      accepting = acceptance().accept(token, { password: 'secreta123' }).catch((error: unknown) => error)
      await claimed
    })
    let delivery: { status: string } | undefined
    let outcome: unknown

    try {
      delivery = await owner.resend(first.eId, 'EMAIL')
      release()
      outcome = await accepting
    } finally {
      release()
      readSpy.mockRestore()
      updateSpy?.mockRestore()
    }
    // La aceptación falla (su enlace fue reemplazado), el empleado sigue invitado y el enlace nuevo quedó enviado.
    expect(outcome).toMatchObject({ extensions: expect.objectContaining({ code: 'INVITATION_INVALID' }) })
    expect(delivery?.status).toBe('SENT')
    expect(sentEmails.length - emails).toBe(1)
    expect((await rowsOf(first.eId)).map(row => row.status)).toEqual(['REVOKED', 'SENT'])
    expect(await employeeOf('h6c@example.com')).toMatchObject({ status: 'INVITED', idUser: null })
  })

  it('H7: una aceptación que quedó a medias (empleado activo, token sin consumir) se completa al reintentar la misma cuenta', async () => {
    const owner = await racing()
    const { eId, delivery } = await owner.invite({ name: 'A Medias', email: 'h7@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const token = decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1])

    // Estado atascado: el reclamo del empleado quedó escrito y el consumo del token no.
    await app.models.User.schema('public').create({ id: 'h7-user', email: 'h7@example.com', name: 'A Medias', password: 'h:secreta123' })
    await app.Employee.schema(app.tenant(STORE_A)).update({ status: 'ACTIVE', idUser: 'h7-user', acceptedAt: new Date() }, { where: { eId } })

    await expectCode(acceptance().accept(token, { password: 'otra-clave-1' }), 'INVITATION_INVALID')
    expect((await invitationsOf(eId)).map(row => row.status)).toEqual(['SENT'])
    expect(await app.Membership.schema('public').count({ where: { userId: 'h7-user', idStore: STORE_A } })).toBe(0)

    await expect(acceptance().accept(token, { password: 'secreta123' })).resolves.toMatchObject({ success: true, idStore: STORE_A })
    expect((await invitationsOf(eId)).map(row => row.status)).toEqual(['ACCEPTED'])
    expect(await app.Membership.schema('public').findOne({ where: { userId: 'h7-user', idStore: STORE_A }, raw: true })).toMatchObject({ eId, status: 'ACTIVE' })
    expect(await PendingIndex().count({ where: { eId } })).toBe(0)
  })

  it('H7: la misma aceptación a medias se completa desde la sesión de esa cuenta (sin enlace), no desde otra', async () => {
    const owner = await racing()
    const { eId } = await owner.invite({ name: 'A Medias Sesión', email: 'h7b@example.com', idRole: roleCashier, channel: 'EMAIL' })

    await app.models.User.schema('public').create({ id: 'h7b-user', email: 'h7b@example.com', name: 'A Medias Sesión', password: 'h:random' })
    const verifiedSecurity = { get: async () => ({ authVersion: 0, passwordSetAt: null, emailVerifiedAt: new Date() }), markPasswordSet: async () => undefined, markEmailVerified: async () => undefined }
    const bySession = () => new app.InvitationAcceptanceService(fakeHasher, undefined, verifiedSecurity)

    await app.Employee.schema(app.tenant(STORE_A)).update({ status: 'ACTIVE', idUser: 'otra-cuenta', acceptedAt: new Date() }, { where: { eId } })
    await expectCode(bySession().acceptForAccount('h7b-user', STORE_A, eId), 'INVITATION_INVALID')
    expect((await invitationsOf(eId)).map(row => row.status)).toEqual(['SENT'])

    await app.Employee.schema(app.tenant(STORE_A)).update({ idUser: 'h7b-user' }, { where: { eId } })
    await expect(bySession().acceptForAccount('h7b-user', STORE_A, eId)).resolves.toMatchObject({ success: true, idStore: STORE_A })
    expect((await invitationsOf(eId)).map(row => row.status)).toEqual(['ACCEPTED'])
  })

  it('H9: un segundo envío de la misma cuenta mientras la primera aceptación está entre el reclamo y el consumo deja a ambos con éxito y al empleado activo', async () => {
    const owner = await racing()
    const { eId, delivery } = await owner.invite({ name: 'Doble Envío', email: 'h9@example.com', idRole: roleCashier, channel: 'EMAIL' })
    const token = decodeURIComponent(delivery.inviteUrl.split('/invitation/')[1])
    const audit = { record: jest.fn(async (_event: { type: string }) => undefined) }
    const withAudit = () => new app.InvitationAcceptanceService(fakeHasher, undefined, undefined, audit)
    const original = app.Invitation.update
    let fired = false
    let second: unknown
    // La primera aceptación ya reclamó al empleado; antes de consumir su token llega el reintento de la misma cuenta.
    const spy = jest.spyOn(app.Invitation, 'update').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      if (!fired && (args[0] as { status?: string })?.status === 'ACCEPTED') {
        fired = true
        second = await withAudit().accept(token, { password: 'secreta123' }).catch((error: unknown) => error)
      }

      return await original.apply(this, args)
    })
    let first: unknown

    try { first = await withAudit().accept(token, { password: 'secreta123' }).catch((error: unknown) => error) } finally { spy.mockRestore() }
    expect(fired).toBe(true)
    expect(second).toMatchObject({ success: true })
    expect(first).toMatchObject({ success: true })
    const employee = await employeeOf('h9@example.com')

    expect(employee.status).toBe('ACTIVE')
    const account = await app.models.User.schema('public').findOne({ where: { email: 'h9@example.com' }, raw: true }) as { id: string }

    expect(employee.idUser).toBe(account.id)
    expect((await invitationsOf(eId)).map(row => row.status)).toEqual(['ACCEPTED'])
    expect(audit.record.mock.calls.filter(([event]) => event.type === 'EMPLOYEE_INVITATION_ACCEPTED')).toHaveLength(1)
    expect(await app.Membership.schema('public').count({ where: { userId: account.id, idStore: STORE_A } })).toBe(1)
  })

  it('H8: con tres invitaciones del mismo createdAt, la sesión encuentra la vigente (id mayor) y no una revocada', async () => {
    const owner = await racing()
    const { eId } = await owner.invite({ name: 'Empate Sesión', email: 'h8@example.com', idRole: roleCashier, channel: 'EMAIL' })

    await app.models.User.schema('public').create({ id: 'h8-user', email: 'h8@example.com', name: 'Empate Sesión', password: 'h:random' })
    const table = app.Invitation.schema(app.tenant(STORE_A))
    const current = await table.findOne({ where: { eId }, raw: true }) as Record<string, unknown>

    // Tres con el mismo `createdAt`: la vigente lleva el id mayor y es la última insertada; las otras dos, revocadas.
    await table.update({ idInvitation: '00000000-0000-4000-8000-000000000801', status: 'REVOKED' }, { where: { eId } })
    await table.create({ ...current, idInvitation: 'eeeeeeee-0000-4000-8000-000000000802', tokenHash: 'h8-revocada-2', status: 'REVOKED' })
    await table.create({ ...current, idInvitation: 'ffffffff-0000-4000-8000-0000000008ff', tokenHash: 'h8-vigente', status: 'SENT' })
    const verifiedSecurity = { get: async () => ({ authVersion: 0, passwordSetAt: null, emailVerifiedAt: new Date() }), markPasswordSet: async () => undefined, markEmailVerified: async () => undefined }
    const bySession = () => new app.InvitationAcceptanceService(fakeHasher, undefined, verifiedSecurity)

    expect((await bySession().listForAccount('h8-user')).items).toEqual([expect.objectContaining({ idStore: STORE_A, eId })])
    await expect(bySession().acceptForAccount('h8-user', STORE_A, eId)).resolves.toMatchObject({ success: true })
    expect(live(await rowsOf(eId))).toEqual([])
  })
})
