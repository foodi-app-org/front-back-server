/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Cuentas vinculadas (misma persona): vincular con prueba fresca, listar
 * comercios, cambiar de cuenta y anular el vínculo al cambiar la contraseña.
 */
const STORE_OWN = 'link-store-own'
const OWNER = 'link-owner' // dueño de STORE_OWN
const sandbox = createTenantSandbox(STORE_OWN, { id: OWNER })

jest.setTimeout(180_000)

/* eslint-disable @typescript-eslint/no-require-imports */
let models: any
let AccountLinkService: any
let AccountLinkError: any
let security: any
let accounts: any
let controller: any
let tokenService: any
const audit: Array<{ type: string, userId?: string | null }> = []
const notices: string[] = []
const EMPLOYEE = 'link-employee' // cuenta usada como empleado, sin comercio propio
const STRANGER = 'link-stranger'
const service = (overrides: Record<string, unknown> = {}) => new AccountLinkService({
  accounts,
  identities: { findBySubject: async () => null, link: async (x: unknown) => x },
  security,
  verifier: { verify: async (token: string) => ({ subject: `sub-${token}`, email: token === 'google-owner' ? `${OWNER}@test.local` : 'nadie@test.local', emailVerified: true, name: 'x', picture: null }) },
  verifyPassword: async (email: string, password: string) => {
    if (email === `${OWNER}@test.local` && password === 'clave-dueno-123') return { id: OWNER }
    throw new Error('bad')
  },
  listStores: require('@shared/infrastructure/authorization/access-resolver').listUserStores,
  audit: { record: async (event: { type: string, userId?: string | null }) => { audit.push(event) } },
  notify: async (account: { email: string }) => { notices.push(account.email) },
  ...overrides
})
const mockRes = () => {
  const res: any = { statusCode: 0, body: null, cookies: [] as unknown[] }

  res.status = (code: number) => { res.statusCode = code

 return res }
  res.json = (body: unknown) => { res.body = body

 return res }
  res.cookie = (...args: unknown[]) => { res.cookies.push(args)

 return res }
  res.clearCookie = () => res

  return res
}
const bearer = (sub: string, extra: Record<string, unknown> = {}) => ({
  authorization: `Bearer ${tokenService.generate({ sub, email: `${sub}@test.local`, name: sub, av: 0, ...extra })}`
})

beforeAll(async () => {
  await sandbox.setup()
  models = sandbox.db.models
  for (const id of [EMPLOYEE, STRANGER]) {
    await models.User.schema('public').create({ id, email: `${id}@test.local`, name: id })
  }
  ;({ AccountLinkService, AccountLinkError } = require('@modules/auth/application/use-cases/account-link.use-case'))
  const { SequelizeUserSecurityRepository } = require('@modules/auth/infrastructure/repositories/sequelize-user-security.repository')
  const { SequelizeAccountRepository } = require('@modules/auth/infrastructure/repositories/sequelize-account.repository')

  security = new SequelizeUserSecurityRepository()
  accounts = new SequelizeAccountRepository()
  const { AuthController } = require('@modules/auth/interfaces/res/controllers/auth.controller')

  controller = new AuthController()
  tokenService = require('@modules/auth/infrastructure/services').AuthCollaborators.tokenService
})

afterAll(() => sandbox.teardown())

describe('Vincular cuentas', () => {
  it('con la contraseña de la otra cuenta: el empleado ve los comercios de su cuenta propietaria', async () => {
    const linked = await service().linkWithPassword(EMPLOYEE, `${OWNER}@test.local`, 'clave-dueno-123')

    expect(linked).toMatchObject({ userId: OWNER, stores: [expect.objectContaining({ idStore: STORE_OWN, isOwner: true })] })

    const list = await service().list(EMPLOYEE)

    expect(list.map((a: { userId: string }) => a.userId)).toEqual([OWNER])
    // Simétrico: desde la cuenta propietaria también se ve la de empleado.
    expect((await service().list(OWNER)).map((a: { userId: string }) => a.userId)).toEqual([EMPLOYEE])
    expect(notices).toContain(`${OWNER}@test.local`)
    expect(audit.some(e => e.type === 'ACCOUNT_LINKED' && e.userId === OWNER)).toBe(true)
  })

  it('sin prueba válida no se vincula: contraseña errónea, Google de una cuenta inexistente o la misma cuenta', async () => {
    await expect(service().linkWithPassword(STRANGER, `${OWNER}@test.local`, 'mala')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' })
    await expect(service().linkWithGoogle(STRANGER, 'google-nadie')).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND' })
    await expect(service().linkWithGoogle(OWNER, 'google-owner')).rejects.toMatchObject({ code: 'SAME_ACCOUNT' })
    expect(await service().list(STRANGER)).toEqual([])
    await expect(service().assertLinked(STRANGER, OWNER)).rejects.toBeInstanceOf(AccountLinkError)
  })

  it('cambiar la contraseña (auth version) de cualquiera de las dos anula el vínculo', async () => {
    await service().linkWithGoogle(STRANGER, 'google-owner')
    await expect(service().assertLinked(STRANGER, OWNER)).resolves.toMatchObject({ id: OWNER })

    await security.bumpAuthVersion(OWNER)
    await expect(service().assertLinked(STRANGER, OWNER)).rejects.toMatchObject({ code: 'NOT_LINKED' })
    await expect(service().assertLinked(EMPLOYEE, OWNER)).rejects.toMatchObject({ code: 'NOT_LINKED' })
    expect(await service().list(OWNER)).toEqual([])

    // Volver a vincular renueva la prueba.
    await service().linkWithPassword(EMPLOYEE, `${OWNER}@test.local`, 'clave-dueno-123')
    await expect(service().assertLinked(EMPLOYEE, OWNER)).resolves.toMatchObject({ id: OWNER })
  })

  it('desvincular corta el acceso de inmediato', async () => {
    await service().linkWithGoogle(STRANGER, 'google-owner')
    expect(await service().unlink(STRANGER, OWNER)).toBe(true)
    await expect(service().assertLinked(STRANGER, OWNER)).rejects.toMatchObject({ code: 'NOT_LINKED' })
  })
})

describe('Endpoints de cambio de cuenta', () => {
  const { forgetAuthVersion } = require('@modules/auth/infrastructure/services/auth-version.service')
  const versionOf = async (id: string) => (await security.get(id)).authVersion

  it('sin sesión, con sesión temporal o con token viejo se rechaza', async () => {
    let res = mockRes()

    await controller.switchAccount({ headers: {}, body: { userId: OWNER } }, res)
    expect(res.statusCode).toBe(401)

    res = mockRes()
    await controller.switchAccount({ headers: bearer(EMPLOYEE, { sid: 'temp-1' }), body: { userId: OWNER } }, res)
    expect(res.statusCode).toBe(403)

    await security.bumpAuthVersion(STRANGER)
    forgetAuthVersion(STRANGER)
    res = mockRes()
    await controller.listLinks({ headers: bearer(STRANGER, { av: 0 }) }, res)
    expect(res.statusCode).toBe(401)
  })

  it('una cuenta no vinculada no puede cambiar a otra', async () => {
    forgetAuthVersion(STRANGER)
    const res = mockRes()

    await controller.switchAccount({ headers: bearer(STRANGER, { av: await versionOf(STRANGER) }), body: { userId: OWNER } }, res)
    expect(res.statusCode).toBe(403)
    expect(res.body).toMatchObject({ code: 'NOT_LINKED' })
  })

  it('vinculada: cambia a la cuenta propietaria con su propio token y su comercio', async () => {
    forgetAuthVersion(EMPLOYEE); forgetAuthVersion(OWNER)
    const res = mockRes()

    await controller.switchAccount({
      headers: bearer(EMPLOYEE, { av: await versionOf(EMPLOYEE) }), body: { userId: OWNER, idStore: STORE_OWN }, cookies: {}, ip: '127.0.0.1'
    }, res)

    expect(res.statusCode).toBe(200)
    expect(res.body.data.user.id).toBe(OWNER)
    expect(res.body.data.store?.idStore).toBe(STORE_OWN)
    expect(tokenService.verify(res.body.data.token).sub).toBe(OWNER)
    expect(res.body.data.user.password).toBeUndefined()
  })
})

describe('Reautenticación al cambiar de cuenta (V4)', () => {
  const later = () => new Date(Date.now() + 16 * 60_000) // fuera de la ventana de 15 min

  beforeAll(async () => {
    await service().linkWithPassword(EMPLOYEE, `${OWNER}@test.local`, 'clave-dueno-123')
  })

  it('recién vinculada no pide confirmación; pasada la ventana exige STEP_UP_REQUIRED', async () => {
    await expect(service().assertLinked(EMPLOYEE, OWNER)).resolves.toMatchObject({ id: OWNER })
    await expect(service({ now: later }).assertLinked(EMPLOYEE, OWNER)).rejects.toMatchObject({ code: 'STEP_UP_REQUIRED' })
  })

  it('la prueba debe ser de la cuenta destino: contraseña o Google de otra cuenta no sirven', async () => {
    await expect(service({ now: later }).assertLinked(EMPLOYEE, OWNER, { password: 'mala' })).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' })
    // El token de Google pertenece a otra cuenta (nadie@test.local).
    await expect(service({ now: later }).assertLinked(EMPLOYEE, OWNER, { idToken: 'google-nadie' })).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' })
  })

  it('con la prueba correcta cambia y la prueba queda fresca para los siguientes cambios', async () => {
    await expect(service({ now: later }).assertLinked(EMPLOYEE, OWNER, { idToken: 'google-owner' })).resolves.toMatchObject({ id: OWNER })
    await expect(service({ now: later }).assertLinked(EMPLOYEE, OWNER)).resolves.toMatchObject({ id: OWNER })
  })

  it('iniciar sesión en la cuenta destino también cuenta como prueba fresca', async () => {
    const muchLater = () => new Date(Date.now() + 60 * 60_000)

    await expect(service({ now: muchLater }).assertLinked(EMPLOYEE, OWNER)).rejects.toMatchObject({ code: 'STEP_UP_REQUIRED' })
    await service({ now: muchLater }).recordAuthentication(OWNER)
    await expect(service({ now: muchLater }).assertLinked(EMPLOYEE, OWNER)).resolves.toMatchObject({ id: OWNER })
  })

  it('el endpoint responde 403 STEP_UP_REQUIRED y rechaza una contraseña incorrecta de la cuenta destino', async () => {
    const { forgetAuthVersion } = require('@modules/auth/infrastructure/services/auth-version.service')
    const { SequelizeAccountLinkModel } = require('@modules/auth/infrastructure/db/sequelize/models/sequelize-account-link.model')

    // Envejece la prueba de OWNER.
    await SequelizeAccountLinkModel.schema('public').update({ proofAtA: new Date(0), proofAtB: new Date(0) }, { where: {} })
    forgetAuthVersion(EMPLOYEE)
    const headers = bearer(EMPLOYEE, { av: (await security.get(EMPLOYEE)).authVersion })
    let res = mockRes()

    await controller.switchAccount({ headers, body: { userId: OWNER }, cookies: {} }, res)
    expect(res.statusCode).toBe(403)
    expect(res.body).toMatchObject({ code: 'STEP_UP_REQUIRED' })

    // El controlador usa el verificador real (LoginUserUseCase): contraseña errónea → 401.
    res = mockRes()
    await controller.switchAccount({ headers, body: { userId: OWNER, password: 'no-es' }, cookies: {} }, res)
    expect(res.statusCode).toBe(401)
  })

  it('rechaza el cambio si el vínculo se elimina durante la verificación de identidad', async () => {
    await service().linkWithPassword(EMPLOYEE, `${OWNER}@test.local`, 'clave-dueno-123')
    const unlinkDuringProof = service({
      now: later,
      identities: {
        findBySubject: async () => {
          await service().unlink(EMPLOYEE, OWNER)

          return null
        },
        link: async () => ({ userId: OWNER })
      }
    })

    await expect(unlinkDuringProof.assertLinked(EMPLOYEE, OWNER, {
      identity: {
        subject: 'google-owner-subject',
        email: `${OWNER}@test.local`,
        emailVerified: true,
        name: 'Owner',
        picture: null
      }
    })).rejects.toMatchObject({ code: 'NOT_LINKED' })
  })
})

describe('Cambio de cuenta mediante el broker OIDC', () => {
  const brokerModule = require('@modules/auth/infrastructure/services/identity-broker.service')
  const broker = brokerModule.identityBroker
  const jwt = require('jsonwebtoken')
  const { generateKeyPairSync, randomUUID } = require('node:crypto')
  const { forgetAuthVersion } = require('@modules/auth/infrastructure/services/auth-version.service')
  const versionOf = async (id: string) => (await security.get(id)).authVersion
  const sessionFamilyId = 'broker-test-family-employee'
  const refreshCookieName = require('@modules/auth/interfaces/res/cookies/refresh-token.cookie').REFRESH_COOKIE_NAME
  const refreshCookie = (userId: string, familyId = sessionFamilyId) => ({
    [refreshCookieName]: tokenService.generateRefreshToken({ sub: userId, email: `${userId}@test.local`, name: userId, familyId, av: 0 })
  })
  const originalEnv = {
    enabled: process.env.AUTH_BROKER_ENABLED,
    url: process.env.AUTH_BROKER_URL,
    signingKey: process.env.AUTH_BROKER_SIGNING_PUBLIC_KEY
  }
  let privateKey: string
  let publicKey: string
  let installationId: string

  beforeAll(() => {
    const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })

    privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    process.env.AUTH_BROKER_ENABLED = 'true'
    process.env.AUTH_BROKER_URL = 'https://auth-broker-service.vercel.app'
    process.env.AUTH_BROKER_SIGNING_PUBLIC_KEY = publicKey
    installationId = broker.installationId
    forgetAuthVersion(EMPLOYEE)
    forgetAuthVersion(OWNER)
  })

  afterAll(() => {
    if (originalEnv.enabled === undefined) delete process.env.AUTH_BROKER_ENABLED
    else process.env.AUTH_BROKER_ENABLED = originalEnv.enabled
    if (originalEnv.url === undefined) delete process.env.AUTH_BROKER_URL
    else process.env.AUTH_BROKER_URL = originalEnv.url
    if (originalEnv.signingKey === undefined) delete process.env.AUTH_BROKER_SIGNING_PUBLIC_KEY
    else process.env.AUTH_BROKER_SIGNING_PUBLIC_KEY = originalEnv.signingKey
  })

  const transaction = (overrides: Record<string, unknown> = {}, email = `${OWNER}@test.local`) => {
    const transactionId = randomUUID()
    const oidcNonce = Buffer.from(randomUUID()).toString('base64url')
    const purpose = 'ACCOUNT_SWITCH'

    broker.pending.set(transactionId, {
      sessionFamilyId, installationId, purpose,
      actorUserId: EMPLOYEE, targetUserId: OWNER,
      storeId: STORE_OWN, invitationRef: null, expectedEmail: null, invitationToken: null,
      oidcNonce, expiresAt: Date.now() + 60_000, ...overrides
    })
    const issuer = new URL('https://auth-broker-service.vercel.app').origin
    const assertion = jwt.sign({
      iss: issuer, aud: installationId, sub: `broker-${transactionId}`,
      email, email_verified: true, name: 'Owner',
      transaction_id: transactionId, nonce: oidcNonce
    }, privateKey, { algorithm: 'RS256', expiresIn: '60s' })

    return { transactionId, assertion }
  }

  it('verifica firma, actor, destino y comercio; emite sesión destino una vez', async () => {
    await service().linkWithPassword(EMPLOYEE, `${OWNER}@test.local`, 'clave-dueno-123')
    const proof = transaction()
    const req = {
      headers: bearer(EMPLOYEE, { av: await versionOf(EMPLOYEE) }),
      body: proof,
      cookies: refreshCookie(EMPLOYEE),
      ip: '127.0.0.1'
    }
    const res = mockRes()

    await controller.identityComplete(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.body.data.user.id).toBe(OWNER)
    expect(res.body.data.store.idStore).toBe(STORE_OWN)
    expect(tokenService.verify(res.body.data.token).sub).toBe(OWNER)

    const replay = mockRes()

    await controller.identityComplete(req, replay)
    expect(replay.statusCode).toBe(404)
  })

  it('rechaza completar la transacción desde otra cuenta y no consume el intento', async () => {
    const proof = transaction()
    const req = {
      headers: bearer(STRANGER, { av: await security.get(STRANGER).then((value: { authVersion: number }) => value.authVersion) }),
      body: proof,
      cookies: refreshCookie(STRANGER, 'broker-test-family-stranger')
    }
    const res = mockRes()

    await controller.identityComplete(req, res)
    expect(res.statusCode).toBe(403)
    expect(broker.pending.has(proof.transactionId)).toBe(true)
  })

  it('vincula la cuenta destino con la identidad verificada por el broker sin emitir otra sesión', async () => {
    await service().unlink(EMPLOYEE, OWNER)
    const proof = transaction({ purpose: 'ACCOUNT_LINK', targetUserId: null, storeId: null })
    const req = {
      headers: bearer(EMPLOYEE, { av: await versionOf(EMPLOYEE) }),
      body: proof,
      cookies: refreshCookie(EMPLOYEE),
      ip: '127.0.0.1'
    }
    const res = mockRes()

    await controller.identityComplete(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.body.data.userId).toBe(OWNER)
    expect(res.body.data.email).toBe(`${OWNER}@test.local`)
    expect(res.cookies).toHaveLength(0)
    expect((await service().list(EMPLOYEE)).map((account: { userId: string }) => account.userId)).toContain(OWNER)
  })

  it('rechaza completar desde otra familia de sesión del mismo usuario', async () => {
    const proof = transaction()
    const req = {
      headers: bearer(EMPLOYEE, { av: await versionOf(EMPLOYEE) }),
      body: proof,
      cookies: refreshCookie(EMPLOYEE, 'another-session-family')
    }
    const res = mockRes()

    await controller.identityComplete(req, res)
    expect(res.statusCode).toBe(403)
    expect(broker.pending.has(proof.transactionId)).toBe(true)
  })

  it('no inicia una vinculación broker sin cookie de sesión renovable', async () => {
    const req = {
      headers: bearer(EMPLOYEE, { av: await versionOf(EMPLOYEE) }),
      body: { purpose: 'ACCOUNT_LINK' },
      cookies: {},
      get: () => 'http://localhost:3000'
    }
    const res = mockRes()

    await controller.identityStart(req, res)
    expect(res.statusCode).toBe(401)
  })

  it('una invitación inexistente responde con su código para que el cliente descarte el enlace', async () => {
    const req = {
      headers: {},
      body: { purpose: 'INVITATION', invitationToken: `${randomUUID()}.no-existe` },
      cookies: {},
      get: () => 'http://localhost:3000'
    }
    const res = mockRes()

    await controller.identityStart(req, res)
    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual(expect.objectContaining({ success: false, code: 'INVITATION_INVALID' }))
  })

  it('vincula el inicio de la operación a la familia de refresh de la sesión', async () => {
    const start = jest.spyOn(broker, 'start').mockResolvedValue({
      transactionId: randomUUID(),
      authorizationUrl: 'https://auth-broker-service.vercel.app/authorize/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa?state=state',
      expiresAt: new Date(Date.now() + 60_000).toISOString()
    })

    try {
      const req = {
        headers: bearer(EMPLOYEE, { av: await versionOf(EMPLOYEE) }),
        body: { purpose: 'ACCOUNT_LINK' },
        cookies: refreshCookie(EMPLOYEE),
        get: () => 'http://localhost:3000'
      }
      const res = mockRes()

      await controller.identityStart(req, res)
      expect(res.statusCode).toBe(201)
      expect(start).toHaveBeenCalledWith(expect.objectContaining({
        purpose: 'ACCOUNT_LINK', actorUserId: EMPLOYEE, sessionFamilyId
      }))
    } finally {
      start.mockRestore()
    }
  })

  it('clasifica una clave pública ausente como fallo de configuración, no como credencial inválida', async () => {
    const proof = transaction()
    const originalKey = process.env.AUTH_BROKER_SIGNING_PUBLIC_KEY

    delete process.env.AUTH_BROKER_SIGNING_PUBLIC_KEY
    try {
      const req = {
        headers: bearer(EMPLOYEE, { av: await versionOf(EMPLOYEE) }),
        body: proof,
        cookies: refreshCookie(EMPLOYEE)
      }
      const res = mockRes()

      await controller.identityComplete(req, res)
      expect(res.statusCode).toBe(503)
      expect(res.body.code).toBe('IDENTITY_BROKER_MISCONFIGURED')
      expect(broker.pending.has(proof.transactionId)).toBe(true)
    } finally {
      if (originalKey === undefined) delete process.env.AUTH_BROKER_SIGNING_PUBLIC_KEY
      else process.env.AUTH_BROKER_SIGNING_PUBLIC_KEY = originalKey
    }
  })

  it('reserva 401 para una aserción inválida y no consume la transacción', async () => {
    const proof = transaction()
    const req = {
      headers: bearer(EMPLOYEE, { av: await versionOf(EMPLOYEE) }),
      body: { ...proof, assertion: 'not-a-signed-assertion' },
      cookies: refreshCookie(EMPLOYEE)
    }
    const res = mockRes()

    await controller.identityComplete(req, res)
    expect(res.statusCode).toBe(401)
    expect(res.body.code).toBe('INVALID_IDENTITY_ASSERTION')
    expect(broker.pending.has(proof.transactionId)).toBe(true)
  })

  it('el inicio con una aserción de Google válida limpia el bloqueo de contraseña', async () => {
    const { authRateLimiter } = require('@shared/infrastructure/security/rate-limiter')
    const { LOGIN_EMAIL_LIMIT, readAccessLocks } = require('../infrastructure/services/access-locks')
    const email = 'broker-login@test.local'
    const key = `${LOGIN_EMAIL_LIMIT.name}:${email}`

    for (let i = 0; i < LOGIN_EMAIL_LIMIT.limit; i++) {
      await authRateLimiter.consume(key, LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs)
    }
    expect(await readAccessLocks(email, null)).toEqual([expect.objectContaining({ reason: 'PASSWORD_ATTEMPTS' })])

    const proof = transaction({ purpose: 'LOGIN', storeId: null }, email)
    const res = mockRes()

    await controller.identityComplete({ body: proof, headers: {} }, res)

    expect(res.statusCode).toBe(200)
    expect(res.body.data.user.email).toBe(email)
    expect(await readAccessLocks(email, null)).toEqual([])
  })
})

describe('Token de acceso corto (V4)', () => {
  it('dura 15 minutos por defecto y es configurable dentro de límites', () => {
    const { accessTokenTtlSeconds, JwtTokenService } = require('@modules/auth/infrastructure/services/jwt-token.service')

    expect(accessTokenTtlSeconds({})).toBe(900)
    expect(accessTokenTtlSeconds({ ACCESS_TOKEN_TTL_SECONDS: '300' })).toBe(300)
    expect(accessTokenTtlSeconds({ ACCESS_TOKEN_TTL_SECONDS: '5' })).toBe(900)
    expect(accessTokenTtlSeconds({ ACCESS_TOKEN_TTL_SECONDS: 'abc' })).toBe(900)

    const jwtService = new JwtTokenService()
    const claims = jwtService.verify(jwtService.generate({ sub: 'u1', email: 'u1@test.local', name: 'u1' })) as { exp: number, iat: number }

    expect(claims.exp - claims.iat).toBe(900)
  })
})

describe('Vencimiento del vínculo y aviso al entrar (V5)', () => {
  const days = (n: number) => () => new Date(Date.now() + n * 24 * 60 * 60_000)
  const switchNotices: Array<{ to: string, from: string }> = []
  const withNotices = (now?: () => Date) => service({
    now,
    notifySwitch: async (account: { email: string }, fromEmail: string) => { switchNotices.push({ to: account.email, from: fromEmail }) }
  })

  beforeAll(async () => {
    await service().linkWithPassword(EMPLOYEE, `${OWNER}@test.local`, 'clave-dueno-123')
  })

  it('la lista muestra cuándo se vinculó y cuándo vence (90 días por defecto)', async () => {
    const [linked] = await service().list(EMPLOYEE)
    const lifetime = new Date(linked.expiresAt).getTime() - new Date(linked.linkedAt).getTime()

    expect(Math.round(lifetime / (24 * 60 * 60_000))).toBe(90)
  })

  it('pasados 90 días el vínculo vence: no aparece y no permite cambiar; volver a vincular lo renueva', async () => {
    expect(await service({ now: days(91) }).list(EMPLOYEE)).toEqual([])
    await service().linkWithPassword(EMPLOYEE, `${OWNER}@test.local`, 'clave-dueno-123')
    await expect(service({ now: days(91) }).assertLinked(EMPLOYEE, OWNER)).rejects.toMatchObject({ code: 'NOT_LINKED' })

    await service().linkWithPassword(EMPLOYEE, `${OWNER}@test.local`, 'clave-dueno-123')
    expect((await service({ now: days(30) }).list(EMPLOYEE)).map((a: { userId: string }) => a.userId)).toEqual([OWNER])
  })

  it('al entrar por el vínculo se avisa por correo a la cuenta destino, como máximo cada 12 h', async () => {
    const owner = await accounts.findById(OWNER)

    await withNotices().noticeSwitch(EMPLOYEE, owner)
    await withNotices().noticeSwitch(EMPLOYEE, owner) // inmediato: no repite
    expect(switchNotices).toEqual([{ to: `${OWNER}@test.local`, from: `${EMPLOYEE}@test.local` }])

    await withNotices(() => new Date(Date.now() + 13 * 60 * 60_000)).noticeSwitch(EMPLOYEE, owner)
    expect(switchNotices).toHaveLength(2)
  })
})

describe('Correos de seguridad de vínculos', () => {
  it('están apagados por defecto y solo se encienden con ACCOUNT_LINK_EMAILS=true', () => {
    const { accountLinkEmailsEnabled } = require('@modules/auth/infrastructure/services')

    expect(accountLinkEmailsEnabled({})).toBe(false)
    expect(accountLinkEmailsEnabled({ ACCOUNT_LINK_EMAILS: '1' })).toBe(false)
    expect(accountLinkEmailsEnabled({ ACCOUNT_LINK_EMAILS: 'true' })).toBe(true)
  })
})
