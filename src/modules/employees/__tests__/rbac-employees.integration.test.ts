/** @jest-environment node */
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
  logout: async (id: string) => { gatewayState.set(id, 'disconnected') }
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

const employeesService = async (userId: string, store: string, now?: () => Date) => {
  const access = await app.loadAccess(ctx(userId, store))
  return new app.EmployeesService({
    access,
    gateway: fakeGateway,
    whatsapp: new app.WhatsappSessionsService(access, fakeGateway),
    email: fakeEmail,
    now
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
    await db.query(`CREATE TABLE IF NOT EXISTS "store_memberships" ("id" TEXT PRIMARY KEY, "userId" TEXT, "idStore" TEXT, "eId" TEXT, "status" TEXT, "createdAt" TEXT, "updatedAt" TEXT)`)
    await db.query(`INSERT INTO "store_memberships" VALUES ('legacy-1','legacy-user','${STORE_A}','legacy-e','ACTIVE','2026-11-29 00:00:00.000 +00:00','2026-11-29 00:00:00.000 +00:00')`)

    await migration.up(db.getQueryInterface(), 'public')

    const legacy = await db.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='store_memberships'`, { type: 'SELECT' })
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

  it('el enlace usa http y la IP de la red local en desarrollo', async () => {
    const service = await employeesService(OWNER_A, STORE_A)
    const { delivery } = await service.invite({ name: 'Iván', email: 'ivan@example.com', idRole: roleCashier, channel: 'EMAIL' })
    expect(delivery.inviteUrl).toMatch(/^http:\/\/(\d{1,3}(\.\d{1,3}){3}|localhost):3000\/invitation\//)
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
