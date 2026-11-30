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
