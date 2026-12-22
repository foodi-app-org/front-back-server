/** @jest-environment node */
import type { AddressInfo } from 'node:net'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Real HTTP path on SQLite with the real migrations: pairing code → device cookie → sign-in gate
 * of a store that requires paired devices, and revocation ending the session.
 * A test-only middleware plays the LAN gateway (sets req.ip from `x-test-ip`).
 */
const STORE = 'pair-http-store'
const OWNER = 'pair-http-owner'
const sandbox = createTenantSandbox(STORE, { id: OWNER })

jest.setTimeout(180_000)

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
let server: import('node:http').Server
let base: string
let service: any
let ownerId: string
const LAN = '192.168.77.20'
const EMAIL = 'dueno-pair@x.co'
const PASSWORD = 'Clave-segura-1'
const post = async (path: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
const cookieOf = (res: Response): string | null => {
  const raw = res.headers.get('set-cookie') ?? ''
  const match = /pos_device=([^;]+)/.exec(raw)

  return match ? match[1] : null
}
const server_: import('../domain/device-pairing').DeviceOrigin = { ip: '127.0.0.1', isServer: true, secret: null, userAgent: null }

beforeAll(async () => {
  await sandbox.setup()
  const express = require('express')
  const cookieParser = require('cookie-parser')
  const routes = require('@shared/infrastructure/res/routes').default

  service = require('../main/device-pairing.factory').devicePairing()
  const app = express()

  app.use(cookieParser())
  app.use((req: any, _res: unknown, next: () => void) => {
    const ip = req.get('x-test-ip')

    if (ip) Object.defineProperty(req, 'ip', { value: ip })
    next()
  })
  app.use('/api', express.json(), routes)
  server = app.listen(0)
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth`

  const registered = await post('/register', { name: 'Dueño', email: EMAIL, password: PASSWORD })

  expect(registered.status).toBe(201)
  ownerId = ((await registered.json()) as { data: { user: { id: string } } }).data.user.id
  // The sandbox store becomes this account's store.
  await sandbox.db.models.Store.schema('public').update({ id: ownerId }, { where: { idStore: STORE } })
})

afterAll(async () => {
  await new Promise(resolve => server.close(resolve))
  await sandbox.teardown()
})

beforeEach(() => { require('../../../shared/infrastructure/security/rate-limiter').authRateLimiter.reset() })

const loginFrom = async (headers: Record<string, string>) => await post('/password', { email: EMAIL, password: PASSWORD, idStore: STORE }, headers)

describe('device pairing over HTTP', () => {
  it('a network device signs in freely while the store does not require pairing', async () => {
    expect((await loginFrom({ 'x-test-ip': LAN })).status).toBe(200)
  })

  it('once required, an unpaired network device is refused before any session is issued', async () => {
    await service.setRequired(STORE, true, ownerId, server_)
    const res = await loginFrom({ 'x-test-ip': LAN })

    expect(res.status).toBe(403)
    expect(res.headers.get('set-cookie') ?? '').not.toMatch(/rt=/)
    expect(await res.json()).toMatchObject({ success: false, code: 'DEVICE_NOT_PAIRED' })
    // The server computer is always admitted.
    expect((await loginFrom({})).status).toBe(200)
  })

  it('status tells the device it must be paired', async () => {
    const res = await fetch(`${base}/devices/status?idStore=${STORE}`, { headers: { 'x-test-ip': LAN } })

    expect((await res.json()).data).toEqual({ isServer: false, required: true, paired: false, deviceName: null })
  })

  it('pairs with the code, sets an HttpOnly cookie and then admits the device', async () => {
    const { code } = await service.createCode(STORE, ownerId, null)
    const paired = await post('/devices/pair', { code: code.toLowerCase(), name: 'Tablet entrada' }, { 'x-test-ip': LAN })

    expect(paired.status).toBe(200)
    expect(paired.headers.get('set-cookie')).toMatch(/HttpOnly/i)
    const secret = cookieOf(paired)

    expect(secret).toBeTruthy()
    expect(await paired.json()).toMatchObject({ success: true, data: { name: 'Tablet entrada', idStore: STORE } })

    // Single use.
    expect((await post('/devices/pair', { code, name: 'Otra' }, { 'x-test-ip': LAN })).status).toBe(400)

    const cookie = `pos_device=${secret}`
    const status = await fetch(`${base}/devices/status?idStore=${STORE}`, { headers: { 'x-test-ip': LAN, cookie } })

    expect((await status.json()).data).toMatchObject({ paired: true, deviceName: 'Tablet entrada' })
    expect((await loginFrom({ 'x-test-ip': LAN, cookie })).status).toBe(200)
  })

  it('revoking the device ends its session (refresh refused) and blocks it again', async () => {
    const { code } = await service.createCode(STORE, ownerId, null)
    const secret = cookieOf(await post('/devices/pair', { code, name: 'Caja 2' }, { 'x-test-ip': LAN }))
    const cookie = `pos_device=${secret}`
    const login = await loginFrom({ 'x-test-ip': LAN, cookie })

    expect(login.status).toBe(200)
    const refresh = /rt=([^;]+)/.exec(login.headers.get('set-cookie') ?? '')?.[1]

    expect(refresh).toBeTruthy()

    const device = (await service.list(STORE)).find((d: { name: string }) => d.name === 'Caja 2')

    await service.revoke(STORE, device.id, ownerId)

    const refreshed = await post('/refresh', {}, { 'x-test-ip': LAN, cookie: `${cookie}; rt=${refresh}` })

    expect(refreshed.status).toBe(401)
    expect((await loginFrom({ 'x-test-ip': LAN, cookie })).status).toBe(403)
  })

  it('a browser signed in before pairing: its session becomes the device one (who is on it, revocation)', async () => {
    // Signed in from a store it may (server origin here), then paired: the rt cookie travels to /api/auth.
    const login = await loginFrom({})
    const refresh = /rt=([^;]+)/.exec(login.headers.get('set-cookie') ?? '')?.[1]

    expect(refresh).toBeTruthy()
    const { code } = await service.createCode(STORE, ownerId, null)
    const secret = cookieOf(await post('/devices/pair', { code, name: 'Celular de Ana' }, { 'x-test-ip': LAN, cookie: `rt=${refresh}` }))
    const device = (await service.list(STORE)).find((d: { name: string }) => d.name === 'Celular de Ana')
    const users = (await service.activeUsers(STORE, [device.id])).get(device.id)

    expect(users).toEqual([expect.objectContaining({ userId: ownerId, email: EMAIL, temporary: false })])

    // Refreshing from the paired browser keeps a single link (same family).
    const cookie = `pos_device=${secret}`
    const refreshed = await post('/refresh', {}, { 'x-test-ip': LAN, cookie: `${cookie}; rt=${refresh}` })

    expect(refreshed.status).toBe(200)
    expect((await service.activeUsers(STORE, [device.id])).get(device.id)).toHaveLength(1)

    await service.revoke(STORE, device.id, ownerId)
    const rotated = /rt=([^;]+)/.exec(refreshed.headers.get('set-cookie') ?? '')?.[1]

    expect((await post('/refresh', {}, { 'x-test-ip': LAN, cookie: `${cookie}; rt=${rotated}` })).status).toBe(401)
  })

  it('a session opened elsewhere is linked to the paired browser on its next refresh', async () => {
    const { code } = await service.createCode(STORE, ownerId, null)
    const secret = cookieOf(await post('/devices/pair', { code, name: 'Celular sin sesión' }, { 'x-test-ip': LAN }))
    const device = (await service.list(STORE)).find((d: { name: string }) => d.name === 'Celular sin sesión')

    expect((await service.activeUsers(STORE, [device.id])).get(device.id) ?? []).toHaveLength(0)
    const login = await loginFrom({})
    const refresh = /rt=([^;]+)/.exec(login.headers.get('set-cookie') ?? '')?.[1]
    const refreshed = await post('/refresh', {}, { 'x-test-ip': LAN, cookie: `pos_device=${secret}; rt=${refresh}` })

    expect(refreshed.status).toBe(200)
    expect((await service.activeUsers(STORE, [device.id])).get(device.id)).toEqual([expect.objectContaining({ userId: ownerId })])
  })

  it('signing in again from a paired browser links the new session, whatever store it lands in', async () => {
    // Paired in another store (where the employee works); signs in to their own store (STORE).
    const OTHER = 'pair-http-other-store'
    const { code } = await service.createCode(OTHER, ownerId, null)
    const secret = cookieOf(await post('/devices/pair', { code, name: 'Celular reingreso' }, { 'x-test-ip': LAN }))
    const device = (await service.list(OTHER)).find((d: { name: string }) => d.name === 'Celular reingreso')

    const server = { ip: '127.0.0.1', isServer: true, secret: null, userAgent: null }

    // Their own store does not require pairing: the sign-in admits no device there.
    await service.setRequired(STORE, false, ownerId, server)
    try {
      expect((await loginFrom({ 'x-test-ip': LAN, cookie: `pos_device=${secret}` })).status).toBe(200)
      expect((await service.activeUsers(OTHER, [device.id])).get(device.id)).toEqual([expect.objectContaining({ userId: ownerId })])
    } finally {
      await service.setRequired(STORE, true, ownerId, server)
    }
  })

  it('announces an employee entering a store, never the owner, naming the paired device and account', async () => {
    const { eventBus } = await import('../../../shared/infrastructure/event-bus')
    const { announceEmployeeEntry } = await import('../main/device-pairing.factory')
    const publish = jest.spyOn(eventBus, 'publish').mockImplementation(() => undefined)
    const { code } = await service.createCode(STORE, ownerId, null)
    const secret = cookieOf(await post('/devices/pair', { code, name: 'Caja de Valeria' }, { 'x-test-ip': LAN }))
    const origin = { ip: '::ffff:192.168.77.12', isServer: false, secret, userAgent: 'Mozilla/5.0 (Linux; Android 10)' }

    const entries = () => publish.mock.calls.map(([event]) => event).filter(event => event.name === 'device_pairing.employee_signed_in')

    try {
      await announceEmployeeEntry({ idStore: STORE, isOwner: true, user: { id: ownerId }, origin, via: 'SIGN_IN' })
      expect(entries()).toHaveLength(0)

      // Switch: only the user id is known; name and email come from the account.
      await announceEmployeeEntry({ idStore: STORE, isOwner: false, user: { id: ownerId }, origin, via: 'SWITCH' })
      expect(entries()).toHaveLength(1)
      expect(entries()[0]).toMatchObject({
        payload: { kind: 'SIGNED_IN', via: 'SWITCH', storeId: STORE, userId: ownerId, email: EMAIL, deviceName: 'Caja de Valeria', paired: true, ip: '192.168.77.12' }
      })
    } finally {
      publish.mockRestore()
    }
  })

  it('the main computer lists who signed in from the server addresses only, latest per account', async () => {
    const register = sandbox.db.models.Device.schema(`tenant_${STORE}`)
    const now = Date.now()

    await register.bulkCreate([
      { dId: 'mc-1', userId: ownerId, deviceId: 'fp-main', deviceName: 'Chrome en macOS', ip: '::1', dState: 0, createdAt: new Date(now - 60_000), updatedAt: new Date(now - 60_000) },
      { dId: 'mc-2', userId: 'emp-lan', deviceId: 'fp-phone', deviceName: 'Chrome en Android', ip: '::ffff:192.168.77.12', dState: 0, createdAt: new Date(now), updatedAt: new Date(now) },
      { dId: 'mc-3', userId: null, deviceId: 'fp-anon', deviceName: 'Navegador', ip: '127.0.0.1', dState: 0, createdAt: new Date(now), updatedAt: new Date(now) }
    ])
    const { isServerAddress } = await import('../interfaces/http/device-origin')
    const users = await service.mainComputerUsers(STORE, isServerAddress)

    expect(users).toEqual([expect.objectContaining({ userId: ownerId, email: EMAIL, temporary: false })])
    await register.destroy({ where: { dId: ['mc-1', 'mc-2', 'mc-3'] } })
  })

  it('announces the redeemed code so the screen showing it hides it', async () => {
    const { eventBus } = await import('../../../shared/infrastructure/event-bus')
    const publish = jest.spyOn(eventBus, 'publish').mockImplementation(() => undefined)
    const { id, code } = await service.createCode(STORE, ownerId, null)

    try {
      expect((await post('/devices/pair', { code, name: 'Tablet barra' }, { 'x-test-ip': LAN })).status).toBe(200)
      const paired = publish.mock.calls.map(([event]) => event).find(event => event.name === 'device_pairing.device_paired')

      expect(paired?.payload).toMatchObject({ kind: 'PAIRED', storeId: STORE, codeId: id, deviceName: 'Tablet barra' })
    } finally {
      publish.mockRestore()
    }
  })

  it('wrong codes are refused and count towards the per-address limit', async () => {
    for (let i = 0; i < 10; i++) expect((await post('/devices/pair', { code: 'AAAAAAAA' }, { 'x-test-ip': '192.168.77.99' })).status).toBe(400)
    expect((await post('/devices/pair', { code: 'AAAAAAAA' }, { 'x-test-ip': '192.168.77.99' })).status).toBe(429)
  })
})

describe('pairing code redemption on SQLite', () => {
  const { randomUUID } = require('node:crypto')
  const { SequelizeDevicePairingRepository } = require('../infrastructure/db/sequelize/sequelize-device-pairing.repository')
  const repository = new SequelizeDevicePairingRepository()
  const now = new Date()
  const newCode = async (expiresAt = new Date(now.getTime() + 60_000)) => {
    const codeHash = randomUUID().replace(/-/g, '').padEnd(64, '0')

    await repository.createCode({ id: randomUUID(), idStore: STORE, codeHash, createdBy: ownerId, expiresAt })

    return codeHash
  }
  const redeem = async (codeHash: string, overrides: Record<string, unknown> = {}) => await repository.redeemCode({
    codeHash, now, deviceId: randomUUID(), name: 'Caja repo', secretHash: randomUUID(), userAgent: null, ip: LAN, ...overrides
  })

  it('an expired code pairs nothing', async () => {
    const before = (await service.list(STORE)).length

    await expect(redeem(await newCode(new Date(now.getTime() - 1)))).resolves.toBeNull()
    expect((await service.list(STORE)).length).toBe(before)
  })

  it('a code is redeemed once', async () => {
    const codeHash = await newCode()

    await expect(redeem(codeHash)).resolves.toMatchObject({ created: true, code: { idStore: STORE, createdBy: ownerId } })
    await expect(redeem(codeHash)).resolves.toBeNull()
  })

  it('of two concurrent redemptions exactly one wins', async () => {
    const codeHash = await newCode()
    const results = await Promise.all([redeem(codeHash), redeem(codeHash)])

    expect(results.filter(Boolean)).toHaveLength(1)
  })

  it('the same browser paired again keeps its row, takes the new name and consumes the code', async () => {
    const secretHash = randomUUID()
    const first = await redeem(await newCode(), { secretHash })
    const codeHash = await newCode()
    const again = await redeem(codeHash, { secretHash, name: 'Caja renombrada' })

    expect(again).toMatchObject({ created: false, device: { id: first.device.id, name: 'Caja renombrada' } })
    expect((await service.list(STORE)).find((d: { id: string }) => d.id === first.device.id)?.name).toBe('Caja renombrada')
    await expect(redeem(codeHash, { secretHash })).resolves.toBeNull()
  })

  it('a failed device write leaves the code unused (one transaction)', async () => {
    const codeHash = await newCode()
    const taken = (await service.list(STORE))[0].id

    await expect(redeem(codeHash, { deviceId: taken })).rejects.toThrow()
    await expect(redeem(codeHash)).resolves.toMatchObject({ created: true })
  })
})
