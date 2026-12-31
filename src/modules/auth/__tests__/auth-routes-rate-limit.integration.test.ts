/** @jest-environment node */
import type { AddressInfo } from 'node:net'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Camino HTTP real (Express + rutas de /api/auth): el middleware asíncrono
 * deja pasar hasta el límite, responde 429 con Retry-After después, y no
 * afecta otras rutas ni otros correos.
 */
const sandbox = createTenantSandbox('rl-http', { id: 'rl-http-owner' })

jest.setTimeout(180_000)

/* eslint-disable @typescript-eslint/no-require-imports */
let server: import('node:http').Server
let base: string

beforeAll(async () => {
  await sandbox.setup()
  const express = require('express')
  const routes = require('@modules/auth/interfaces/res/routes/auth.routes').default
  const app = express()

  app.use(express.json())
  app.use('/api/auth', routes)
  server = app.listen(0)
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth`
})

afterAll(async () => {
  await new Promise(resolve => server.close(resolve))
  await sandbox.teardown()
})

const login = async (email: string) => await fetch(`${base}/password`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'mala-clave' })
})

describe('Límite de intentos en las rutas HTTP de login', () => {
  it('8 intentos fallidos por correo responden 401; el 9.º responde 429 con Retry-After', async () => {
    for (let i = 0; i < 8; i++) expect((await login('victima@x.co')).status).toBe(401)
    const blocked = await login('victima@x.co')

    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(await blocked.json()).toMatchObject({ success: false, error: expect.stringContaining('Demasiados intentos') })
  })

  it('otro correo desde la misma IP sigue pudiendo intentar (hasta el límite por IP)', async () => {
    expect((await login('otra@x.co')).status).toBe(401)
  })

  it('las rutas sin límite (refresh) no se ven afectadas', async () => {
    const res = await fetch(`${base}/refresh`, { method: 'POST' })

    expect(res.status).toBe(401)
  })
})

describe('Enlace de contraseña por correo', () => {
  const forgot = async (email: string) => {
    const res = await fetch(`${base}/password/forgot`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) })

    return { status: res.status, body: await res.json() as { success: boolean, code?: string, error?: string, message?: string } }
  }
  const mail = require('../../../shared/infrastructure/mail/email-sender.factory')

  afterEach(() => { jest.restoreAllMocks() })

  it('sin correo configurado no afirma un envío, orienta al propietario y responde igual exista o no la cuenta', async () => {
    jest.spyOn(mail, 'isEmailConfigured').mockReturnValue(false)
    const known = await forgot('rl-http-owner@test.local')

    expect(known).toEqual(await forgot('nadie@test.local'))
    expect(known).toMatchObject({ status: 503, body: { success: false, code: 'EMAIL_UNAVAILABLE', error: expect.stringMatching(/no enviamos ningún enlace.*entra con Google/) } })
  })

  it('con correo responde igual exista o no la cuenta', async () => {
    const { AuthServices } = require('../infrastructure/services')

    jest.spyOn(mail, 'isEmailConfigured').mockReturnValue(true)
    const execute = jest.spyOn(AuthServices.requestPasswordReset, 'execute').mockResolvedValue(undefined)
    const known = await forgot('rl-http-owner@test.local')

    expect(known).toEqual(await forgot('nadie@test.local'))
    expect(known).toMatchObject({ status: 202, body: { success: true, message: expect.stringMatching(/^Si el correo está registrado/) } })
    expect(execute).toHaveBeenCalledTimes(2)
  })
})

describe('Seguridad de la propia cuenta', () => {
  it.each([['GET', 'account/security'], ['POST', 'account/password-token']])('%s /%s exige sesión', async (method, path) => {
    const res = await fetch(`${base}/${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {}) })

    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ success: false, error: 'Debes iniciar sesión.' })
  })
})

describe('Seguridad de la propia cuenta, con sesión', () => {
  const { authRateLimiter } = require('../../../shared/infrastructure/security/rate-limiter')
  const { AuthServices } = require('../infrastructure/services')
  const { AccountSecurityError } = require('../application/use-cases/account-security.use-case')
  const PASSWORD = 'Clave-segura-1'
  let session: { userId: string, token: string }
  const post = async (path: string, body: Record<string, unknown>) => {
    const res = await fetch(`${base}/account/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', authorization: `Bearer ${session.token}` }, body: JSON.stringify(body)
    })

    return { status: res.status, body: await res.json() }
  }

  beforeAll(async () => {
    const { AuthCollaborators } = require('../infrastructure/services')
    const res = await fetch(`${base}/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Dueña', email: 'duena@x.co', password: PASSWORD })
    })
    const userId = ((await res.json()) as { data: { user: { id: string } } }).data.user.id
    const { authVersion } = await AuthCollaborators.userSecurityRepository.get(userId)

    session = { userId, token: AuthCollaborators.tokenService.generate({ sub: userId, av: authVersion }) }
    await sandbox.db.models.Store.schema('public').create({ idStore: 'rl-own', id: userId, storeName: 'Propio', deliveryTimeMinutes: 30, emailStore: 'o@x.co', storePhone: '3000000003' })
  })
  beforeEach(() => { authRateLimiter.reset() })
  afterEach(() => { jest.restoreAllMocks() })
  afterAll(() => { authRateLimiter.reset() })

  it('GET /account/security responde solo correo y si hay contraseña, también a quien posee un comercio', async () => {
    const res = await fetch(`${base}/account/security`, { headers: { authorization: `Bearer ${session.token}` } })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, data: { email: 'duena@x.co', hasPassword: true } })
  })

  it('con la contraseña actual entrega un token que sirve', async () => {
    const issued = await post('password-token', { password: PASSWORD })

    expect(issued.status).toBe(200)
    expect(await AuthServices.resetPassword.check(issued.body.data.resetToken)).toBe(true)
    expect(await post('password-token', { password: 'otra' })).toMatchObject({ status: 403, body: { success: false, code: 'NOT_CONFIRMED' } })
  })

  it('cada campo llega al servicio y la cuenta es la de la sesión, aunque el cuerpo diga otra o traiga un comercio', async () => {
    const issue = jest.spyOn(AuthServices.accountSecurity, 'issuePasswordToken').mockResolvedValue({})
    const body = { proof: 'prueba', password: 'clave', idStore: 'comercio-ajeno', userId: 'otra-cuenta' }

    await post('password-token', body)
    expect(issue).toHaveBeenCalledWith(session.userId, { proof: 'prueba', password: 'clave' }, expect.stringContaining('127.0.0.1'))
  })

  it.each([
    ['NOT_CONFIRMED', 403], ['LOCKED', 429], ['NOT_FOUND', 404], ['UNAVAILABLE', 503]
  ])('%s responde %i con su código y mensaje', async (code, status) => {
    const error = new AccountSecurityError(code, `mensaje ${code}`, status)

    jest.spyOn(AuthServices.accountSecurity, 'issuePasswordToken').mockRejectedValue(error)
    expect(await post('password-token', {})).toEqual({ status, body: { success: false, code, error: `mensaje ${code}` } })
  })
})

describe('Bloqueo por reintentos de contraseña', () => {
  const { authRateLimiter } = require('../../../shared/infrastructure/security/rate-limiter')

  beforeEach(() => { authRateLimiter.reset() })
  afterAll(() => { authRateLimiter.reset() })

  const post = async (path: string, body: Record<string, unknown>) => await fetch(`${base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  })
  const register = async (email: string) => {
    const res = await post('/register', { name: 'Bloq', email, password: 'Clave-segura-1' })

    expect(res.status).toBe(201)

    return ((await res.json()) as { data: { user: { id: string } } }).data.user.id
  }

  it('cada fallo dice cuántos intentos quedan; al agotarlos, 429 con el motivo y el tiempo', async () => {
    for (let i = 0; i < 8; i++) {
      const res = await login('cuenta@x.co')

      expect(res.status).toBe(401)
      expect(await res.json()).toMatchObject({ attemptsLeft: 7 - i })
    }
    const blocked = await login('cuenta@x.co')

    expect(blocked.status).toBe(429)
    expect(await blocked.json()).toMatchObject({ limit: 'login:email', retryAfterSeconds: expect.any(Number) })
  })

  it('un ingreso correcto reinicia los fallos de ese correo', async () => {
    await register('ok@x.co')
    for (let i = 0; i < 7; i++) expect((await login('ok@x.co')).status).toBe(401)
    expect((await post('/password', { email: 'ok@x.co', password: 'Clave-segura-1' })).status).toBe(200)
    expect(await (await login('ok@x.co')).json()).toMatchObject({ attemptsLeft: 7 })
  })

  it('cambiar la contraseña con un enlace de recuperación quita el bloqueo', async () => {
    const userId = await register('reset@x.co')

    for (let i = 0; i < 8; i++) await login('reset@x.co')
    expect((await login('reset@x.co')).status).toBe(429)

    const { SequelizePasswordResetRepository } = require('../infrastructure/repositories/sequelize-password-reset.repository')
    const { hashResetToken } = require('../application/use-cases/password-reset.use-case')
    const token = 'r'.repeat(43)

    await new SequelizePasswordResetRepository().issue({ userId, tokenHash: hashResetToken(token), expiresAt: new Date(Date.now() + 600_000), requestIp: null })
    expect((await post('/password/reset', { token, password: 'Nueva-clave-9' })).status).toBe(200)

    expect((await post('/password', { email: 'reset@x.co', password: 'Nueva-clave-9' })).status).toBe(200)
  })

  it('Google verificado elimina el bloqueo de contraseña solo de la cuenta autenticada', async () => {
    const { AuthServices } = require('../infrastructure/services')
    const { readAccessLocks } = require('../infrastructure/services/access-locks')
    const email = 'google-ok@x.co'
    const otherEmail = 'otra-bloqueada@x.co'
    const userId = await register(email)

    for (const address of [email, otherEmail]) {
      for (let i = 0; i < 8; i++) expect((await login(address)).status).toBe(401)
    }
    for (let i = 0; i < 4; i++) {
      await authRateLimiter.consume(`recovery-send:email:${email}`, 4, 60 * 60_000)
    }

    // Stub the result of Google's external verification; exercise the real HTTP/session path.
    const verifyGoogle = jest.spyOn(AuthServices.googleLogin, 'execute')
      .mockRejectedValueOnce(new Error('Invalid credential'))
      .mockResolvedValueOnce({ account: { id: userId, email, name: 'Bloq', password: null }, authVersion: 0 })

    try {
      expect((await post('/google', { idToken: 'invalid' })).status).toBe(401)
      expect((await login(email)).status).toBe(429)

      expect((await post('/google', { idToken: 'verified', email: otherEmail })).status).toBe(200)
      expect((await readAccessLocks(email, null)).map((lock: { reason: string }) => lock.reason)).toEqual(['RECOVERY_CODES'])
      expect((await login(otherEmail)).status).toBe(429)
      expect((await post('/password', { email, password: 'Clave-segura-1' })).status).toBe(200)
    } finally {
      verifyGoogle.mockRestore()
    }
  })

  it('el límite por IP no registra un bloqueo en la cuenta ni bloquea Google', async () => {
    const { readAccessLocks } = require('../infrastructure/services/access-locks')

    for (let i = 0; i < 20; i++) await login(`spray${i}@x.co`)

    const email = 'spray-otro@x.co'
    const response = await login(email)

    expect(response.status).toBe(429)
    expect(await response.json()).toMatchObject({ limit: 'login:ip' })
    expect(await readAccessLocks(email, null)).toEqual([])
    expect((await post('/google', { credential: 'x' })).status).not.toBe(429)
  })
})

describe('Registro y login con contraseña (regresión)', () => {
  it('quien se registra puede iniciar sesión con su contraseña y recibe el mismo usuario', async () => {
    const register = await fetch(`${base}/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Nueva', email: 'nueva@x.co', password: 'Clave-segura-1' })
    })

    expect(register.status).toBe(201)
    const registered = await register.json() as { data: { user: { id: string } } }
    const res = await fetch(`${base}/password`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nueva@x.co', password: 'Clave-segura-1' })
    })

    expect(res.status).toBe(200)
    const body = await res.json() as { data: { user: { id: string }, token: string } }

    expect(body.data.user.id).toBe(registered.data.user.id)
    expect(body.data.token).toEqual(expect.any(String))
  })
})

describe('Límite de la recuperación por WhatsApp', () => {
  it('en la ruta solo limita por IP: varios números mal escritos del mismo correo no dan 429', async () => {
    const start = async (phone: string) => await fetch(`${base}/password/whatsapp/start`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'typo@x.co', phone })
    })

    for (let i = 0; i < 8; i++) expect((await start(`30012345${10 + i}`)).status).toBe(200)
  })

  it('tope por IP: 20 por hora', async () => {
    const start = async (i: number) => await fetch(`${base}/password/whatsapp/start`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `ip${i}@x.co`, phone: '3001234567' })
    })

    // The previous test already used 8 of this IP's 20.
    for (let i = 0; i < 12; i++) expect((await start(i)).status).toBe(200)
    expect((await start(99)).status).toBe(429)
  })
})
