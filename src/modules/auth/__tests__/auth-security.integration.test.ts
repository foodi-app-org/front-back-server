/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Authentication security on SQLite with the real migrations:
 * Google login & linking, password reset lifecycle, session revocation,
 * legacy credentials and invitation acceptance with Google.
 */
const STORE = 'auth-sec-store'
const OWNER = 'auth-sec-owner'
const sandbox = createTenantSandbox(STORE, { id: OWNER })

jest.setTimeout(180_000)

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
let m: Record<string, any>
const sentEmails: Array<{ to: string, subject: string, html: string }> = []
const mailer = { send: async (mail: { to: string, subject: string, html: string }) => { sentEmails.push(mail) } }
const fakeHasher = { hash: async (v: string) => `h:${v}`, compare: async (v: string, h: string) => h === `h:${v}` }
/** Fake verified Google identities keyed by "token". */
const googleTokens: Record<string, { subject: string, email: string, name: string }> = {}
const fakeVerifier = {
  verify: async (token: string) => {
    const identity = googleTokens[token]

    if (!identity) throw Object.assign(new Error('invalid'), { code: 'GOOGLE_TOKEN_INVALID' })

    return { ...identity, emailVerified: true, picture: null }
  }
}
const tokenFrom = (html: string): string => {
  const match = /reset-password\/([A-Za-z0-9_-]+)/.exec(html)

  if (!match) throw new Error('sin enlace')

  return match[1]
}
let clock = Date.now()
const now = () => new Date(clock)

beforeAll(async () => {
  await sandbox.setup()

  const security = new (require('@modules/auth/infrastructure/repositories/sequelize-user-security.repository').SequelizeUserSecurityRepository)()
  const accounts = new (require('@modules/auth/infrastructure/repositories/sequelize-account.repository').SequelizeAccountRepository)()
  const identities = new (require('@modules/auth/infrastructure/repositories/sequelize-account.repository').SequelizeIdentityRepository)()
  const resets = new (require('@modules/auth/infrastructure/repositories/sequelize-password-reset.repository').SequelizePasswordResetRepository)()
  const refreshTokens = new (require('@modules/auth/infrastructure/repositories/sequelize-refresh-token.repository').SequelizeRefreshTokenRepository)('public')
  const { GoogleLoginUseCase } = require('@modules/auth/application/use-cases/google-login.use-case')
  const reset = require('@modules/auth/application/use-cases/password-reset.use-case')
  const { passwordResetTemplates } = require('@modules/auth/infrastructure/delivery/password-reset.templates')
  const { LoginUserUseCase } = require('@modules/auth/application/use-cases/login-user.use-case')
  const { SequelizeUserRepository } = require('@modules/user/infrastructure/repositories/sequelize-user.controller.repository')
  const { JwtTokenService } = require('@modules/auth/infrastructure/services/jwt-token.service')
  const { issueRefreshTokenForLogin, RefreshTokenUseCase } = require('@modules/auth/application/use-cases/refresh-token.use-case')
  const authVersion = require('@modules/auth/infrastructure/services/auth-version.service')
  const tokenService = new JwtTokenService()

  m = {
    models: sandbox.db.models,
    security,
    accounts,
    identities,
    refreshTokens,
    tokenService,
    authVersion,
    reset,
    issueRefreshTokenForLogin,
    refreshUseCase: new RefreshTokenUseCase(refreshTokens, tokenService),
    google: new GoogleLoginUseCase(fakeVerifier, accounts, identities, security, refreshTokens, fakeHasher, now),
    requestReset: new reset.RequestPasswordResetUseCase(accounts, resets, mailer, passwordResetTemplates, () => 'http://app.test', now),
    resetPassword: new reset.ResetPasswordUseCase(resets, accounts, fakeHasher, mailer, passwordResetTemplates, authVersion.forgetAuthVersion, now),
    login: new LoginUserUseCase(new SequelizeUserRepository('public'), tokenService, fakeHasher, security)
  }
})

afterAll(() => sandbox.teardown())

const createAccount = async (id: string, email: string, password: string) =>
  await m.models.User.schema('public').create({ id, email, name: id, password: `h:${password}` })
const sessionFor = async (userId: string) => {
  const av = await m.authVersion.currentAuthVersion(userId)
  const access = m.tokenService.generate({ sub: userId, email: 'x', name: 'x', av })
  const { refreshToken } = await m.issueRefreshTokenForLogin({
    refreshTokenRepository: m.refreshTokens, tokenService: m.tokenService, userId, email: 'x', name: 'x', authVersion: av
  })

  return { access, refreshToken }
}
/** Same check the GraphQL context performs. */
const accessStillValid = async (access: string, userId: string) => {
  m.authVersion.forgetAuthVersion(userId)
  const claims = m.tokenService.verify(access)

  return m.authVersion.tokenAuthVersion(claims) === await m.authVersion.currentAuthVersion(userId)
}

describe('Login con Google', () => {
  it('crea la cuenta con contraseña inutilizable y la identifica por sub', async () => {
    googleTokens.t1 = { subject: 'g-1', email: 'nueva@example.com', name: 'Nueva' }
    const first = await m.google.execute('t1')

    expect(first).toMatchObject({ created: true, linked: true })

    // El correo cambia en Google: la cuenta sigue siendo la misma (sub estable).
    googleTokens.t1b = { subject: 'g-1', email: 'otro@example.com', name: 'Nueva' }
    const again = await m.google.execute('t1b')

    expect(again.account.id).toBe(first.account.id)

    const state = await m.security.get(first.account.id)

    expect(state.emailVerifiedAt).not.toBeNull()
    expect(state.passwordSetAt).toBeNull()
    await expect(m.login.execute('nueva@example.com', 'cualquier-cosa')).rejects.toThrow()
  })

  it('pre-hijacking: al vincular una cuenta con correo no verificado se invalida su contraseña y sus sesiones', async () => {
    await createAccount('victim-1', 'victima@example.com', 'clave-del-atacante')
    await m.security.markPasswordSet('victim-1', new Date())
    const attacker = await sessionFor('victim-1')

    expect(await accessStillValid(attacker.access, 'victim-1')).toBe(true)

    googleTokens.t2 = { subject: 'g-victim', email: 'Victima@Example.com', name: 'Víctima' }
    const result = await m.google.execute('t2')

    expect(result).toMatchObject({ linked: true, created: false })
    expect(result.account.id).toBe('victim-1')

    expect(await accessStillValid(attacker.access, 'victim-1')).toBe(false)
    await expect(m.refreshUseCase.execute(attacker.refreshToken)).rejects.toBeTruthy()
    await expect(m.login.execute('victima@example.com', 'clave-del-atacante')).rejects.toThrow()
  })

  it('una identidad de Google ya vinculada no puede asociarse a otra cuenta', async () => {
    await createAccount('other-1', 'otra@example.com', 'x')
    await expect(m.identities.link({ userId: 'other-1', provider: 'google', subject: 'g-victim', email: null }))
      .resolves.toMatchObject({ userId: 'victim-1' })
  })

  it('token de Google no verificado no inicia sesión', async () => {
    await expect(m.google.execute('token-falso')).rejects.toMatchObject({ code: 'GOOGLE_TOKEN_INVALID' })
  })
})

describe('Recuperación de contraseña', () => {
  beforeEach(() => { sentEmails.length = 0 })

  it('no revela si el correo existe', async () => {
    await expect(m.requestReset.deliver('no-existe@example.com', null, '1.1.1.1')).resolves.toBe(false)
    expect(sentEmails).toHaveLength(0)
    await expect(m.requestReset.execute({ email: 'no-existe@example.com' })).resolves.toBeUndefined()
  })

  it('el enlace es de un solo uso, revoca sesiones y obliga a iniciar sesión de nuevo', async () => {
    await createAccount('reset-1', 'reset@example.com', 'vieja-clave')
    await m.security.markPasswordSet('reset-1', new Date())
    const before = await sessionFor('reset-1')

    await m.requestReset.deliver('reset@example.com', '/invitation/abc.def', '1.1.1.1')
    const mail = sentEmails[0]

    expect(mail.to).toBe('reset@example.com')
    expect(mail.html).toContain('next=%2Finvitation%2Fabc.def')
    const token = tokenFrom(mail.html)

    expect(await m.resetPassword.check(token)).toBe(true)
    await m.resetPassword.execute({ token, password: 'nueva-clave-segura' })

    // Un solo uso.
    await expect(m.resetPassword.execute({ token, password: 'otra-clave-123' })).rejects.toThrow('no es válido')
    expect(await m.resetPassword.check(token)).toBe(false)

    // Sesiones anteriores revocadas (access y refresh).
    expect(await accessStillValid(before.access, 'reset-1')).toBe(false)
    await expect(m.refreshUseCase.execute(before.refreshToken)).rejects.toBeTruthy()

    // Contraseña nueva válida, la vieja no.
    await expect(m.login.execute('reset@example.com', 'vieja-clave')).rejects.toThrow()
    const login = await m.login.execute('reset@example.com', 'nueva-clave-segura')

    expect(login.user).not.toHaveProperty('password')
    expect((await m.security.get('reset-1')).emailVerifiedAt).not.toBeNull()
  })

  it('pedir un enlace nuevo invalida el anterior', async () => {
    await m.requestReset.deliver('reset@example.com', null, null)
    await m.requestReset.deliver('reset@example.com', null, null)
    const [first, second] = sentEmails.map(mail => tokenFrom(mail.html))

    expect(await m.resetPassword.check(first)).toBe(false)
    expect(await m.resetPassword.check(second)).toBe(true)
  })

  it('el enlace vence a los 30 minutos', async () => {
    await m.requestReset.deliver('reset@example.com', null, null)
    const token = tokenFrom(sentEmails[0].html)

    clock += 31 * 60_000
    try {
      await expect(m.resetPassword.execute({ token, password: 'clave-tardia-123' })).rejects.toThrow('no es válido')
    } finally {
      clock = Date.now()
    }
  })

  it('carrera: dos consumos simultáneos del mismo enlace → solo uno gana', async () => {
    await m.requestReset.deliver('reset@example.com', null, null)
    const token = tokenFrom(sentEmails[0].html)
    const results = await Promise.allSettled([
      m.resetPassword.execute({ token, password: 'clave-carrera-a' }),
      m.resetPassword.execute({ token, password: 'clave-carrera-b' })
    ])

    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  })

  it('crea la primera contraseña de una cuenta de Google', async () => {
    googleTokens.t3 = { subject: 'g-3', email: 'solo-google@example.com', name: 'G' }
    await m.google.execute('t3')
    await m.requestReset.deliver('solo-google@example.com', null, null)
    await m.resetPassword.execute({ token: tokenFrom(sentEmails[0].html), password: 'mi-primera-clave' })
    await expect(m.login.execute('solo-google@example.com', 'mi-primera-clave')).resolves.toBeTruthy()
  })

  it('valida la política de contraseña y el formato del token', async () => {
    await expect(m.resetPassword.execute({ token: 'corto', password: 'x' })).rejects.toThrow()
    await m.requestReset.deliver('reset@example.com', null, null)
    await expect(m.resetPassword.execute({ token: tokenFrom(sentEmails[0].html), password: '123' })).rejects.toThrow('entre 8')
  })
})

describe('Credenciales heredadas y redirecciones', () => {
  it('cuentas sin contraseña elegida (hash del sub de Google) no entran con contraseña', async () => {
    await createAccount('legacy-1', 'legacy@example.com', '105555555555555555555')
    await expect(m.login.execute('legacy@example.com', '105555555555555555555')).rejects.toThrow('Invalid credentials')
  })

  it('next solo admite rutas internas de invitación (sin open redirect)', () => {
    const { safeNext } = m.reset

    expect(safeNext('/invitation/tienda.token_123')).toBe('/invitation/tienda.token_123')
    for (const evil of ['https://evil.com', '//evil.com', '/\\evil.com', '/dashboard', 'javascript:alert(1)', '/invitation/../admin']) {
      expect(safeNext(evil)).toBeNull()
    }
  })

  it('un refresh token nunca sirve como token de acceso', async () => {
    const { refreshToken } = await sessionFor('reset-1')

    expect(() => m.tokenService.verify(refreshToken)).toThrow()
  })
})

describe('Invitación aceptada con Google', () => {
  it('quien entra con Google con el correo invitado acepta sin contraseña; otra cuenta no', async () => {
    const { InvitationAcceptanceService } = require('@modules/employees/application/invitation-acceptance.service')
    const { createInvitationToken } = require('@modules/employees/domain/invitation-token')
    const { getTenantName } = require('@shared/utils/tenant.utils')
    const employeeModels = require('@modules/employees/infrastructure/db/sequelize/models/sequelize-employee.model')
    const tenant = getTenantName(STORE)
    const role = await m.models.Role.schema(tenant).create({ idStore: STORE, name: 'CAJA', priority: 5, state: 1, permissions: { orders: ['read'] } })
    const employee = await employeeModels.SequelizeEmployeeModel.schema(tenant).create({
      idStore: STORE, name: 'Inv', eEmail: 'invitada@example.com', idRole: role.idRole, status: 'INVITED', eState: 1
    })
    const { token, tokenHash } = createInvitationToken(STORE)

    await employeeModels.SequelizeEmployeeInvitationModel.schema(tenant).create({
      eId: employee.eId, idStore: STORE, tokenHash, channel: 'EMAIL', senderType: 'SYSTEM', recipient: 'invitada@example.com',
      status: 'SENT', expiresAt: new Date(Date.now() + 3600_000), createdBy: OWNER
    })

    googleTokens.t4 = { subject: 'g-4', email: 'invitada@example.com', name: 'Inv' }
    const google = await m.google.execute('t4')
    const acceptance = new InvitationAcceptanceService(fakeHasher, () => new Date(), m.security)

    expect((await acceptance.preview(token, 'otra-persona')).sessionMatches).toBe(false)
    await expect(acceptance.accept(token, {}, 'otra-persona')).rejects.toBeTruthy()

    expect((await acceptance.preview(token, google.account.id)).sessionMatches).toBe(true)
    await expect(acceptance.accept(token, {}, google.account.id)).resolves.toMatchObject({ success: true, idStore: STORE })
  })
})
