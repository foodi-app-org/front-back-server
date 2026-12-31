/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Acceso temporal por QR (SQLite + migraciones reales): generación,
 * verificación de identidad, consumo atómico, sesión temporal, revocación,
 * aislamiento entre comercios y auditoría.
 */
const STORE_A = 'qr-store-a'
const STORE_B = 'qr-store-b'
const OWNER_A = 'qr-owner-a'
const OWNER_B = 'qr-owner-b'
const sandbox = createTenantSandbox(STORE_A, { id: OWNER_A })

jest.setTimeout(180_000)

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
let m: Record<string, any>
const mails: Array<{ to: string, subject: string, html: string }> = []
const mailer = { send: async (mail: { to: string, subject: string, html: string }) => { mails.push(mail) } }
const whatsappMessages: Array<{ idStore: string, phone: string, text: string }> = []
let whatsappOutcome: 'SENT' | 'NO_SENDER' | 'RATE_LIMITED' | 'FAILED' = 'SENT'
let emailEnabled = true
const whatsapp = {
  send: async (idStore: string, phone: string, text: string) => {
    whatsappMessages.push({ idStore, phone, text })

    return whatsappOutcome
  }
}
const fakeHasher = { hash: async (v: string) => `h:${v}`, compare: async (v: string, h: string) => h === `h:${v}` }
let clock = Date.now()
const now = () => new Date(clock)
const expectCode = async (promise: Promise<unknown>, code: string) => {
  await expect(promise).rejects.toMatchObject({ extensions: expect.objectContaining({ code }) })
}
const tokenOf = (url: string): string => url.split('/access/')[1]
const otpFrom = (html: string): string => {
  const match = />(\d{6})</.exec(html)

  if (!match) throw new Error('sin código')

  return match[1]
}
const createRole = async (store: string, name: string, permissions: Record<string, string[]>) =>
  (await m.models.Role.schema(m.tenant(store)).create({ idStore: store, name, priority: 5, state: 1, permissions })).idRole as string
const createUser = async (id: string, { password, verified }: { password?: string, verified?: boolean } = {}) => {
  await m.models.User.schema('public').create({ id, email: `${id}@test.local`, name: `${id} Apellido`, password: password ? `h:${password}` : 'h:random-unusable' })
  if (password) await m.security.markPasswordSet(id, new Date())
  if (verified) await m.security.markEmailVerified(id, new Date())
}
const createEmployee = async (store: string, userId: string, idRole: string, status = 'ACTIVE') =>
  await m.Employee.schema(m.tenant(store)).create({ idStore: store, idUser: userId, idRole, status, eState: 1, eEmail: `${userId}@test.local`, name: `${userId} Apellido` })
const adminDeps = async (userId: string, store: string) => {
  const access = await m.loadAccess({ User: { id: userId }, restaurant: store })

  if (!access) throw Object.assign(new Error('sin acceso'), { extensions: { code: 'TENANT_ACCESS_DENIED' } })

  return {
    access,
    employees: new m.EmployeesService({ access, gateway: {}, whatsapp: {}, email: mailer }),
    audit: m.audit,
    sessions: m.sessions,
    revokeSessions: m.revokeSessions,
    events: { publish: async (event: unknown) => { m.events.push(event) } },
    baseUrl: () => 'http://pos.local:3000',
    now
  }
}
const generate = async (eId: string, actor = OWNER_A, store = STORE_A) =>
  await new m.uc.GenerateEmployeeAccessQRUseCase(await adminDeps(actor, store)).execute(eId)
const status = async (codeId: string, actor = OWNER_A, store = STORE_A) =>
  await new m.uc.GetEmployeeAccessQRStatusUseCase(await adminDeps(actor, store)).execute(codeId)
const revoke = async (codeId: string, actor = OWNER_A, store = STORE_A) =>
  await new m.uc.RevokeEmployeeAccessQRUseCase(await adminDeps(actor, store)).execute(codeId)
const auditTypes = async (): Promise<string[]> =>
  (await m.models.SecurityEvent.schema('public').findAll({ order: [['createdAt', 'ASC']], raw: true })).map((row: { type: string }) => row.type)
let cashierRole: string
let employees: Record<string, any> = {}

beforeAll(async () => {
  await sandbox.setup()
  const { models } = sandbox.db
  const { getTenantName } = require('@shared/utils/tenant.utils')

  await models.User.schema('public').create({ id: OWNER_B, email: `${OWNER_B}@test.local`, name: OWNER_B })
  await models.Store.schema('public').create({ idStore: STORE_B, id: OWNER_B, storeName: 'Tienda B', deliveryTimeMinutes: 30, emailStore: 'b@test.local', storePhone: '3000000001' })
  await (await sandbox.db.umzug.createUmzugMigrator(getTenantName(STORE_B))).up()

  const authorize = require('@shared/infrastructure/authorization/authorize')
  const security = new (require('@modules/auth/infrastructure/repositories/sequelize-user-security.repository').SequelizeUserSecurityRepository)()
  const accounts = new (require('@modules/auth/infrastructure/repositories/sequelize-account.repository').SequelizeAccountRepository)()
  const sessions = new (require('@modules/auth/infrastructure/repositories/sequelize-temporary-session.repository').SequelizeTemporarySessionRepository)()
  const resets = new (require('@modules/auth/infrastructure/repositories/sequelize-password-reset.repository').SequelizePasswordResetRepository)()
  const { securityAudit } = require('@modules/auth/infrastructure/services/security-audit.service')
  const { JwtTokenService } = require('@modules/auth/infrastructure/services/jwt-token.service')
  const temp = require('@modules/auth/application/use-cases/temporary-session.use-case')
  const guard = require('@modules/auth/infrastructure/services/temporary-session.guard')
  const reset = require('@modules/auth/application/use-cases/password-reset.use-case')
  const { passwordResetTemplates } = require('@modules/auth/infrastructure/delivery/password-reset.templates')
  const { LoginUserUseCase } = require('@modules/auth/application/use-cases/login-user.use-case')
  const { SequelizeUserRepository } = require('@modules/user/infrastructure/repositories/sequelize-user.controller.repository')
  const tokenService = new JwtTokenService()

  m = {
    models,
    tenant: getTenantName,
    loadAccess: authorize.loadAccess,
    enforceTemporaryScope: authorize.enforceTemporaryScope,
    Employee: require('@modules/employees/infrastructure/db/sequelize/models/sequelize-employee.model').SequelizeEmployeeModel,
    EmployeesService: require('@modules/employees/application/employees.service').EmployeesService,
    uc: require('@modules/employees/application/employee-access.use-cases'),
    security,
    sessions,
    audit: securityAudit,
    tokenService,
    guard,
    events: [] as unknown[],
    revokeSessions: new temp.RevokeTemporarySessionUseCase(sessions, securityAudit, guard.forgetTemporarySession),
    resetPassword: new reset.ResetPasswordUseCase(resets, accounts, fakeHasher, mailer, passwordResetTemplates, () => undefined, now, securityAudit),
    login: new LoginUserUseCase(new SequelizeUserRepository('public'), tokenService, fakeHasher, security),
    context: require('@shared/infrastructure/graphql/context').context
  }
  m.redeem = new m.uc.RedeemEmployeeAccessQRUseCase({
    accounts,
    security,
    hasher: fakeHasher,
    mailer,
    audit: securityAudit,
    createSession: new temp.CreateTemporarySessionUseCase(sessions, tokenService, securityAudit, now),
    resets,
    now,
    emailEnabled: () => emailEnabled,
    whatsapp
  })

  cashierRole = await createRole(STORE_A, 'CAJERO', { orders: ['read', 'create'], products: ['read'] })
  const roleB = await createRole(STORE_B, 'CAJERO', { orders: ['read'] })

  await createUser('emp-pass', { password: 'clave-segura-1' })
  await createUser('emp-google', { verified: true })
  await createUser('emp-multi', { password: 'clave-multi-1', verified: true })
  await createUser('emp-invited')
  await createUser('emp-state', { password: 'clave-estado-1' })

  employees = {
    pass: await createEmployee(STORE_A, 'emp-pass', cashierRole),
    google: await createEmployee(STORE_A, 'emp-google', cashierRole),
    multiA: await createEmployee(STORE_A, 'emp-multi', cashierRole),
    multiB: await createEmployee(STORE_B, 'emp-multi', roleB),
    invited: await createEmployee(STORE_A, 'emp-invited', cashierRole, 'INVITED'),
    state: await createEmployee(STORE_A, 'emp-state', cashierRole)
  }
})

afterAll(() => sandbox.teardown())

beforeEach(() => {
  mails.length = 0
  whatsappMessages.length = 0
  whatsappOutcome = 'SENT'
  emailEnabled = true
  clock = Date.now()
})

describe('Generación', () => {
  it('solo para empleados activos; nunca para el propietario', async () => {
    await expectCode(generate(employees.invited.eId), 'EMPLOYEE_NOT_ACTIVE')
    const owner = await m.Employee.schema(m.tenant(STORE_A)).findOne({ where: { idUser: OWNER_A } })

    await expectCode(generate(owner.eId), 'FORBIDDEN')
  })

  it('el QR no contiene datos personales y dura 120 s', async () => {
    const qr = await generate(employees.pass.eId)

    expect(qr).toMatchObject({ status: 'GENERATED', ttlSeconds: 120, roleName: 'CAJERO' })
    expect(tokenOf(qr.url)).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(qr.url).not.toContain('emp-pass')
    expect(qr.url).not.toContain(STORE_A)
  })

  it('regenerar invalida el QR anterior', async () => {
    const first = await generate(employees.pass.eId)
    const second = await generate(employees.pass.eId)

    expect((await status(first.codeId)).status).toBe('REVOKED')
    await expectCode(m.redeem.execute(tokenOf(first.url), { method: 'PASSWORD', password: 'clave-segura-1' }, { sessionUserId: null }), 'ACCESS_CODE_REVOKED')
    expect((await status(second.codeId)).status).toBe('GENERATED')
  })

  it('un administrador de otro comercio no ve ni revoca códigos ajenos', async () => {
    const qr = await generate(employees.pass.eId)

    await expectCode(status(qr.codeId, OWNER_B, STORE_B), 'ACCESS_CODE_INVALID')
    await expectCode(revoke(qr.codeId, OWNER_B, STORE_B), 'ACCESS_CODE_INVALID')
    await expect(adminDeps(OWNER_B, STORE_A)).rejects.toMatchObject({ extensions: { code: 'TENANT_ACCESS_DENIED' } })
  })
})

describe('Verificación de identidad (poseer el QR no basta)', () => {
  it('el administrador no puede canjear el QR con su propia sesión ni sin prueba', async () => {
    const qr = await generate(employees.pass.eId)
    const token = tokenOf(qr.url)
    const preview = await m.redeem.preview(token, OWNER_A)

    expect(preview).toMatchObject({ sessionMismatch: true, sessionMatches: false })

    await expectCode(m.redeem.execute(token, { method: 'SESSION' }, { sessionUserId: OWNER_A }), 'IDENTITY_MISMATCH')
    await expectCode(m.redeem.execute(token, { method: 'SESSION' }, { sessionUserId: null }), 'IDENTITY_MISMATCH')
    await expectCode(m.redeem.execute(token, { method: 'PASSWORD', password: 'adivinanza' }, { sessionUserId: OWNER_A }), 'IDENTITY_NOT_VERIFIED')
    // Sin correo verificado no hay desafío por correo.
    await expectCode(m.redeem.startChallenge(token), 'CHALLENGE_UNAVAILABLE')
    expect((await status(qr.codeId)).status).toBe('GENERATED')
  })

  it('un QR nuevo no da más intentos de contraseña: gasta los del inicio de sesión de la cuenta', async () => {
    const { employeesResolvers } = require('@modules/employees/interfaces/graphql/resolvers/employees.resolver')
    const { LOGIN_EMAIL_LIMIT } = require('@modules/auth/infrastructure/services/access-locks')
    const { authRateLimiter } = require('@shared/infrastructure/security/rate-limiter')
    const redeem = async (token: string, password: string) =>
      await employeesResolvers.Mutation.redeemEmployeeAccess(null, { input: { token, method: 'PASSWORD', password } }, { req: { ip: '10.9.9.9', headers: {} } })
    // El resolver compara con bcrypt; esta suite guarda claves con un cifrado simulado.
    const { BcryptEncrypterService } = require('@modules/auth/infrastructure/services/encrypter.service')
    const { models } = require('@shared/infrastructure/db/sequelize/orm/models')
    const users = models.User.schema('public'); const { password: before } = await users.findOne({ attributes: ['password'], where: { id: 'emp-pass' }, raw: true })

    await users.update({ password: await new BcryptEncrypterService().hash('clave-segura-1') }, { where: { id: 'emp-pass' } })
    const { email } = await m.redeem.deps.accounts.findById('emp-pass'); const key = `${LOGIN_EMAIL_LIMIT.name}:${email.toLowerCase()}`

    try {
      let token = ''

      for (let i = 0; i < LOGIN_EMAIL_LIMIT.limit; i++) {
        if (i % 4 === 0) token = tokenOf((await generate(employees.pass.eId)).url)
        await expectCode(redeem(token, `intento-${i}`), 'IDENTITY_NOT_VERIFIED')
      }
      token = tokenOf((await generate(employees.pass.eId)).url)
      await expectCode(redeem(token, 'clave-segura-1'), 'RATE_LIMITED')

      expect((await authRateLimiter.peek(key, LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs)).blocked).toBe(true)
      await authRateLimiter.clear([key]); await expectCode(redeem(token, 'otra-mala'), 'IDENTITY_NOT_VERIFIED')
      await expect(redeem(token, 'clave-segura-1')).resolves.toHaveProperty('token')
      expect(await authRateLimiter.consume(key, LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs)).toMatchObject({ remaining: LOGIN_EMAIL_LIMIT.limit - 1 })
    } finally { await authRateLimiter.clear([key]); await users.update({ password: before }, { where: { id: 'emp-pass' } }) }
  })

  it('con la sesión global del propio empleado sí canjea', async () => {
    const qr = await generate(employees.pass.eId)
    const result = await m.redeem.execute(tokenOf(qr.url), { method: 'SESSION' }, { sessionUserId: 'emp-pass' })

    expect(result).toMatchObject({ idStore: STORE_A, hasPassword: true, passwordSetupToken: null })
  })
})

describe('Sesión temporal', () => {
  it('token ligado al comercio, 15 min, sin refresh; permisos desde el backend', async () => {
    const qr = await generate(employees.pass.eId)
    const result = await m.redeem.execute(tokenOf(qr.url), { method: 'PASSWORD', password: 'clave-segura-1' }, { sessionUserId: null })
    const claims = m.tokenService.verify(result.token)

    expect(claims).toMatchObject({ sub: 'emp-pass', tid: STORE_A, eid: employees.pass.eId, purpose: 'EMPLOYEE_ACCESS', amr: 'PASSWORD' })
    expect(claims).not.toHaveProperty('permissions')
    expect(claims.exp - claims.iat).toBe(15 * 60)
    expect(await m.guard.checkTemporarySession(claims)).toMatchObject({ ok: true })

    const status1 = await status(qr.codeId)

    expect(status1).toMatchObject({ status: 'REDEEMED', sessionActive: true })
  })

  it('no permite cambiar de comercio ni tocar la identidad global', async () => {
    const qr = await generate(employees.multiA.eId)
    const { token } = await m.redeem.execute(tokenOf(qr.url), { method: 'PASSWORD', password: 'clave-multi-1' }, { sessionUserId: null })
    const req = (restaurant: string | null) => ({ headers: { authorization: `Bearer ${token}`, ...(restaurant ? { restaurant } : {}) }, body: {} })
    const ctxA = await m.context({ req: req(STORE_A), res: null, pubsub: null })

    expect(ctxA.temporarySession).toMatchObject({ idStore: STORE_A })
    // Pertenece también al comercio B, pero esta sesión no sirve allí.
    await expect(m.context({ req: req(STORE_B), res: null, pubsub: null })).rejects.toMatchObject({ extensions: { code: 'TENANT_ACCESS_DENIED' } })
    // Sin cabecera queda fijada a su comercio.
    expect((await m.context({ req: req(null), res: null, pubsub: null })).restaurant).toBe(STORE_A)

    for (const op of ['myStores', 'newRegisterStore']) {
      expect(() => m.enforceTemporaryScope(op, { kind: 'account' }, ctxA)).toThrow()
    }
    expect(() => m.enforceTemporaryScope('myAccessStatus', { kind: 'account' }, ctxA)).not.toThrow()
    expect(() => m.enforceTemporaryScope('getAllOrders', { kind: 'permission', anyOf: [] }, ctxA)).not.toThrow()
  })

  it('un cambio de rol se aplica en la siguiente petición (no se confía en el JWT)', async () => {
    const qr = await generate(employees.state.eId)

    await m.redeem.execute(tokenOf(qr.url), { method: 'PASSWORD', password: 'clave-estado-1' }, { sessionUserId: null })

    const before = await m.loadAccess({ User: { id: 'emp-state' }, restaurant: STORE_A })

    expect(before.permissions.orders).toContain('create')

    const reduced = await createRole(STORE_A, 'SOLO-LECTURA', { orders: ['read'] })

    await employees.state.update({ idRole: reduced })
    const after = await m.loadAccess({ User: { id: 'emp-state' }, restaurant: STORE_A })

    expect(after.permissions.orders).toEqual(['read'])
    await employees.state.update({ idRole: cashierRole })
  })

  it('revocar el QR cierra la sesión temporal de inmediato y avisa solo a esa sesión', async () => {
    const qr = await generate(employees.pass.eId)
    const { token } = await m.redeem.execute(tokenOf(qr.url), { method: 'PASSWORD', password: 'clave-segura-1' }, { sessionUserId: null })
    const claims = m.tokenService.verify(token)

    m.events.length = 0
    const revoked = await revoke(qr.codeId)

    expect(revoked).toMatchObject({ status: 'REVOKED', sessionActive: false })
    expect(await m.guard.checkTemporarySession(claims)).toMatchObject({ ok: false, reason: 'REVOKED' })
    expect(m.events).toEqual([expect.objectContaining({ userId: 'emp-pass', reason: 'SESSION_REVOKED', sessionId: claims.sid })])
  })
})

describe('Un solo uso, expiración y carreras', () => {
  it('QR usado dos veces → rechazado', async () => {
    const qr = await generate(employees.pass.eId)
    const token = tokenOf(qr.url)

    await m.redeem.execute(token, { method: 'PASSWORD', password: 'clave-segura-1' }, { sessionUserId: null })
    await expectCode(m.redeem.execute(token, { method: 'PASSWORD', password: 'clave-segura-1' }, { sessionUserId: null }), 'ACCESS_CODE_USED')
  })

  it('escaneo simultáneo desde dos dispositivos → solo uno obtiene sesión', async () => {
    const qr = await generate(employees.pass.eId)
    const token = tokenOf(qr.url)
    const results = await Promise.allSettled([
      m.redeem.execute(token, { method: 'PASSWORD', password: 'clave-segura-1' }, { sessionUserId: null }),
      m.redeem.execute(token, { method: 'PASSWORD', password: 'clave-segura-1' }, { sessionUserId: null })
    ])

    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  })

  it('QR expirado → rechazado y auditado una sola vez', async () => {
    const qr = await generate(employees.pass.eId)

    clock += 121_000
    await expectCode(m.redeem.execute(tokenOf(qr.url), { method: 'PASSWORD', password: 'clave-segura-1' }, { sessionUserId: null }), 'ACCESS_CODE_EXPIRED')
    expect((await status(qr.codeId)).status).toBe('EXPIRED')
    expect((await status(qr.codeId)).status).toBe('EXPIRED') // consulta idempotente (reconexión)
    const expired = (await m.models.SecurityEvent.schema('public').findAll({ where: { type: 'EMPLOYEE_QR_EXPIRED' }, raw: true }))
      .filter((row: { metadata: unknown }) => JSON.stringify(row.metadata).includes(qr.codeId))

    expect(expired).toHaveLength(1)
  })

  it('empleado suspendido o eliminado no puede canjear', async () => {
    const qr = await generate(employees.state.eId)

    await employees.state.update({ status: 'SUSPENDED' })
    await expectCode(m.redeem.execute(tokenOf(qr.url), { method: 'PASSWORD', password: 'clave-estado-1' }, { sessionUserId: null }), 'EMPLOYEE_NOT_ACTIVE')
    await employees.state.update({ status: 'ACTIVE' })

    const qr2 = await generate(employees.state.eId)

    await employees.state.update({ eState: 0 })
    await expectCode(m.redeem.execute(tokenOf(qr2.url), { method: 'PASSWORD', password: 'clave-estado-1' }, { sessionUserId: null }), 'EMPLOYEE_NOT_ACTIVE')
    await employees.state.update({ eState: 1 })
  })
})

describe('Usuario de Google sin contraseña (desafío por correo verificado)', () => {
  it('código al correo, otro dispositivo bloqueado, intentos limitados y creación de contraseña', async () => {
    const qr = await generate(employees.google.eId)
    const token = tokenOf(qr.url)
    const preview = await m.redeem.preview(token, null)

    expect(preview.methods).toEqual({ session: false, password: false, emailCode: true, whatsappCode: false })
    expect(preview.maskedEmail).toMatch(/^em\*+@test\.local$/)

    const challenge = await m.redeem.startChallenge(token)

    expect(mails[0].to).toBe('emp-google@test.local')
    expect(mails[0].html).not.toContain(token)
    const code = otpFrom(mails[0].html)

    // Otro dispositivo con el mismo QR.
    await expectCode(m.redeem.startChallenge(token), 'ACCESS_CODE_IN_USE')
    await expectCode(m.redeem.execute(token, { method: 'EMAIL_CODE', claim: 'x'.repeat(43), code }, { sessionUserId: null }), 'ACCESS_CODE_IN_USE')

    const wrong = code === '000000' ? '111111' : '000000'

    await expectCode(m.redeem.execute(token, { method: 'EMAIL_CODE', claim: challenge.claim, code: wrong }, { sessionUserId: null }), 'IDENTITY_NOT_VERIFIED')

    // El QR venció mientras verificaba: el desafío (5 min) sigue vigente.
    clock += 150_000
    const result = await m.redeem.execute(token, { method: 'EMAIL_CODE', claim: challenge.claim, code }, { sessionUserId: null })

    expect(result).toMatchObject({ hasPassword: false })
    // Code delivered by e-mail: proves the e-mail, so the first password can be set.
    expect(result.passwordSetupToken).toMatch(/^[A-Za-z0-9_-]{43}$/)

    await m.resetPassword.execute({ token: result.passwordSetupToken, password: 'mi-primera-clave' })
    await expect(m.login.execute('emp-google@test.local', 'mi-primera-clave')).resolves.toBeTruthy()
  })

  it('cinco códigos erróneos revocan el QR', async () => {
    const qr = await generate(employees.google.eId)
    const token = tokenOf(qr.url)
    const { claim } = await m.redeem.startChallenge(token)
    const code = otpFrom(mails[0].html)
    const wrong = code === '000000' ? '111111' : '000000'

    for (let i = 0; i < 5; i++) {
      await expectCode(m.redeem.execute(token, { method: 'EMAIL_CODE', claim, code: wrong }, { sessionUserId: null }), 'IDENTITY_NOT_VERIFIED')
    }
    await expectCode(m.redeem.execute(token, { method: 'EMAIL_CODE', claim, code }, { sessionUserId: null }), 'ACCESS_CODE_REVOKED')
  })
})

describe('Código por WhatsApp (sin proveedor de correo)', () => {
  it('sin correo configurado no ofrece el código por correo y lo envía al WhatsApp registrado', async () => {
    emailEnabled = false
    await employees.google.update({ ePhone: '573001112233' })
    const qr = await generate(employees.google.eId)
    const token = tokenOf(qr.url)
    const preview = await m.redeem.preview(token, null)

    expect(preview.methods).toMatchObject({ session: false, emailCode: false, whatsappCode: true })
    expect(preview.maskedEmail).toBeNull()
    expect(preview.maskedPhone).toBe('+57 ••• 2233')

    await expectCode(m.redeem.startChallenge(token), 'CHALLENGE_UNAVAILABLE')
    const challenge = await m.redeem.startChallenge(token, undefined, null, 'WHATSAPP')

    expect(challenge).toMatchObject({ destination: '+57 ••• 2233', channel: 'WHATSAPP' })
    expect(mails).toHaveLength(0)
    expect(whatsappMessages[0]).toMatchObject({ idStore: STORE_A, phone: '573001112233' })
    expect(whatsappMessages[0].text).not.toContain(token)

    const code = /\*(\d{6})\*/.exec(whatsappMessages[0].text)![1]
    const result = await m.redeem.execute(token, { method: 'EMAIL_CODE', claim: challenge.claim, code }, { sessionUserId: null })

    expect(result.idStore).toBe(STORE_A)
    await employees.google.update({ ePhone: null })
  })

  it('el código por WhatsApp no prueba el correo: sin token de primera contraseña ni aviso por correo; auditoría con canal', async () => {
    await createUser('emp-wa-nopass', { verified: true })
    const employee = await createEmployee(STORE_A, 'emp-wa-nopass', cashierRole)

    await employee.update({ ePhone: '573007778899' })
    const qr = await generate(employee.eId)
    const token = tokenOf(qr.url)
    const challenge = await m.redeem.startChallenge(token, undefined, null, 'WHATSAPP')
    const code = /\*(\d{6})\*/.exec(whatsappMessages[0].text)![1]
    const wrong = code === '000000' ? '111111' : '000000'

    await expectCode(m.redeem.execute(token, { method: 'EMAIL_CODE', claim: challenge.claim, code: wrong }, { sessionUserId: null }), 'IDENTITY_NOT_VERIFIED')
    const result = await m.redeem.execute(token, { method: 'EMAIL_CODE', claim: challenge.claim, code }, { sessionUserId: null })

    expect(result).toMatchObject({ idStore: STORE_A, hasPassword: false, passwordSetupToken: null })
    expect(mails).toHaveLength(0)

    const events = await m.models.SecurityEvent.schema('public').findAll({ where: { userId: 'emp-wa-nopass' }, raw: true }) as Array<{ type: string, metadata: unknown }>
    const meta = (type: string) => events.filter(event => event.type === type).map(event => typeof event.metadata === 'string' ? JSON.parse(event.metadata) : event.metadata)

    expect(meta('EMPLOYEE_QR_REDEEMED')[0]).toMatchObject({ method: 'EMAIL_CODE', channel: 'WHATSAPP' })
    expect(meta('EMPLOYEE_QR_REDEEM_FAILED')[0]).toMatchObject({ reason: 'WRONG_CODE', channel: 'WHATSAPP' })
  })

  it('sin WhatsApp del comercio libera el QR para otro método', async () => {
    await employees.pass.update({ ePhone: '573004445566' })
    const qr = await generate(employees.pass.eId)
    const token = tokenOf(qr.url)

    whatsappOutcome = 'NO_SENDER'
    await expectCode(m.redeem.startChallenge(token, undefined, null, 'WHATSAPP'), 'CHALLENGE_UNAVAILABLE')

    // Store quota used up: nothing was sent, specific message, QR released.
    whatsappOutcome = 'RATE_LIMITED'
    await expect(m.redeem.startChallenge(token, undefined, null, 'WHATSAPP')).rejects.toThrow(/límite de envíos/)

    // El QR no quedó reclamado: otro método (contraseña) sigue disponible.
    const result = await m.redeem.execute(token, { method: 'PASSWORD', password: 'clave-segura-1' }, { sessionUserId: null })

    expect(result.idStore).toBe(STORE_A)
    await employees.pass.update({ ePhone: null })
  })

  it('sin número registrado no se puede pedir el código por WhatsApp', async () => {
    const qr = await generate(employees.pass.eId)
    const token = tokenOf(qr.url)

    expect((await m.redeem.preview(token, null)).methods.whatsappCode).toBe(false)
    await expectCode(m.redeem.startChallenge(token, undefined, null, 'WHATSAPP'), 'CHALLENGE_UNAVAILABLE')
  })
})

describe('Auditoría', () => {
  it('registra los eventos sin tokens ni códigos', async () => {
    const types = await auditTypes()

    for (const type of ['EMPLOYEE_QR_GENERATED', 'EMPLOYEE_QR_REDEEMED', 'EMPLOYEE_QR_EXPIRED', 'EMPLOYEE_QR_REVOKED', 'TEMPORARY_SESSION_CREATED', 'TEMPORARY_SESSION_REVOKED', 'PASSWORD_CREATED']) {
      expect(types).toContain(type)
    }
    const rows = await m.models.SecurityEvent.schema('public').findAll({ raw: true })
    const dump = JSON.stringify(rows)

    expect(dump).not.toMatch(/\/access\/[A-Za-z0-9_-]{43}/)
    expect(dump).not.toMatch(/"(token|code|password|claim)"/)
  })
})

describe('Dispositivo vinculado', () => {
  const accessCodes = () => require('@modules/employees/infrastructure/db/sequelize/models/sequelize-employee-access.model').SequelizeEmployeeAccessCodeModel.schema('public')

  it('un dispositivo no vinculado que canjea el QR es rechazado sin gastar intentos ni consumir el código', async () => {
    const qr = await generate(employees.pass.eId)
    const token = tokenOf(qr.url)
    const linkTemporarySession = jest.fn(async () => undefined)
    const unpaired = {
      admit: jest.fn(async () => { throw new m.uc.DevicePairingRequired('DEVICE_NOT_PAIRED') }),
      needsPairing: async () => true,
      linkTemporarySession
    }

    await expectCode(m.redeem.execute(token, { method: 'PASSWORD', password: 'clave-segura-1' }, { sessionUserId: null, device: unpaired }), 'DEVICE_NOT_PAIRED')
    expect(unpaired.admit).toHaveBeenCalledWith(STORE_A)
    expect(linkTemporarySession).not.toHaveBeenCalled()
    expect((await status(qr.codeId)).status).toBe('GENERATED')
    const row = await accessCodes().findOne({ attributes: ['challengeAttempts', 'redeemedAt'], where: { id: qr.codeId } })

    expect(row).toMatchObject({ challengeAttempts: 0, redeemedAt: null })

    // The code is still usable from a device that is admitted.
    const paired = { admit: async () => 'device-1', needsPairing: async () => true, linkTemporarySession }

    await m.redeem.execute(token, { method: 'PASSWORD', password: 'clave-segura-1' }, { sessionUserId: null, device: paired })
    expect(linkTemporarySession).toHaveBeenCalledWith('device-1', expect.any(String))
    expect((await status(qr.codeId)).status).toBe('REDEEMED')
  })
})
