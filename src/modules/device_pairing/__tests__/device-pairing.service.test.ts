import { DevicePairingService, sha256 } from '../application/device-pairing.service'
import {
  type DeviceOrigin,
  DevicePairingError,
  isLoopbackIp,
  normalizeDeviceName,
  normalizePairingCode,
  type PairedDevice
} from '../domain/device-pairing'
import type {
 DevicePairingRepository, DeviceSessionRef, NewPairingCode, RedeemPairingCode
} from '../domain/device-pairing.repository'

const STORE = 'store-a'
const OTHER_STORE = 'store-b'
const ADMIN = 'admin-1'

class MemoryRepository implements DevicePairingRepository {
  codes: Array<NewPairingCode & { usedAt: Date | null, pairedDeviceId: string | null }> = []

  devices: Array<PairedDevice & { secretHash: string }> = []

  sessions: Array<{ pairedDeviceId: string } & Partial<{ familyId: string, temporarySessionId: string }>> = []

  required = new Map<string, boolean>()

  async createCode (code: NewPairingCode) { this.codes.push({ ...code, usedAt: null, pairedDeviceId: null }) }

  async redeemCode (input: RedeemPairingCode) {
    const row = this.codes.find(code => code.codeHash === input.codeHash && !code.usedAt && code.expiresAt > input.now)

    if (!row) return null
    row.usedAt = input.now
    const code = { id: row.id, idStore: row.idStore, createdBy: row.createdBy }
    const previous = await this.findActive(row.idStore, input.secretHash)

    if (previous) previous.name = input.name
    const device = previous ?? {
      id: input.deviceId, idStore: row.idStore, name: input.name, pairedBy: row.createdBy, userAgent: input.userAgent,
      lastSeenAt: input.now, lastIp: input.ip, revokedAt: null, revokedBy: null, createdAt: input.now, secretHash: input.secretHash
    }

    if (!previous) this.devices.push(device)
    row.pairedDeviceId = device.id

    return { code, device: { ...device }, created: !previous }
  }

  async isKnownSecret (secretHash: string) { return this.devices.some(d => d.secretHash === secretHash && !d.revokedAt) }

  async findActive (idStore: string, secretHash: string) {
    return this.devices.find(d => d.idStore === idStore && d.secretHash === secretHash && !d.revokedAt) ?? null
  }

  touched: string[] = []

  async touch (id: string) { this.touched.push(id) }

  async list (idStore: string) { return this.devices.filter(d => d.idStore === idStore) }

  async rename (idStore: string, id: string, name: string) {
    const device = this.devices.find(d => d.id === id && d.idStore === idStore && !d.revokedAt)

    if (device) device.name = name

    return Boolean(device)
  }

  async revoke (idStore: string, id: string, actorId: string, now: Date) {
    const device = this.devices.find(d => d.id === id && d.idStore === idStore)

    if (!device) return null
    if (device.revokedAt) return 'ALREADY_REVOKED' as const
    Object.assign(device, { revokedAt: now, revokedBy: actorId })

    return 'REVOKED' as const
  }

  async linkSession (pairedDeviceId: string, ref: DeviceSessionRef) {
    const same = this.sessions.some(s => s.pairedDeviceId === pairedDeviceId &&
      ('familyId' in ref ? s.familyId === ref.familyId : s.temporarySessionId === ref.temporarySessionId))

    if (!same) this.sessions.push({ pairedDeviceId, ...ref })
  }

  async signInsFrom () { return [] }

  async accountOf () { return null }

  async secretHashesOf (deviceIds: string[]) {
    return new Map(this.devices.filter(d => deviceIds.includes(d.id)).map(d => [d.id, d.secretHash]))
  }

  async activeIdsOfSecret (secretHash: string) {
    return this.devices.filter(d => d.secretHash === secretHash && !d.revokedAt).map(d => d.id)
  }

  async activeUsers (deviceIds: string[]) {
    return new Map(deviceIds.map(id => [id, this.sessions.filter(s => s.pairedDeviceId === id && s.familyId)
      .map(s => ({ userId: `user-of-${s.familyId}`, name: null, email: null, temporary: false, lastActiveAt: null }))]))
  }

  async sessionsOf (pairedDeviceId: string) {
    const rows = this.sessions.filter(s => s.pairedDeviceId === pairedDeviceId)

    return {
      familyIds: rows.flatMap(r => r.familyId ? [r.familyId] : []),
      temporarySessionIds: rows.flatMap(r => r.temporarySessionId ? [r.temporarySessionId] : [])
    }
  }

  async isRequired (idStore: string) { return this.required.get(idStore) ?? false }

  async setRequired (idStore: string, required: boolean) { this.required.set(idStore, required) }
}

const network = (secret: string | null = null): DeviceOrigin => ({ ip: '192.168.1.20', isServer: false, secret, userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/140.0 Mobile' })
const server: DeviceOrigin = { ip: '127.0.0.1', isServer: true, secret: null, userAgent: null }
const setup = (start = new Date('2026-12-20T10:00:00Z')) => {
  let now = start
  const repository = new MemoryRepository()
  const revokedFamilies: string[] = []
  const revokedTemporary: string[] = []
  const audit = { record: jest.fn(async () => undefined) }
  const service = new DevicePairingService({
    repository,
    audit,
    revokeFamily: async (id) => { revokedFamilies.push(id) },
    revokeTemporarySession: async (id) => { revokedTemporary.push(id) },
    defaultName: () => 'Chrome en Android',
    now: () => now,
    cacheSeconds: 15
  })

  return { service, repository, audit, revokedFamilies, revokedTemporary, advance: (ms: number) => { now = new Date(now.getTime() + ms) } }
}

describe('device pairing domain', () => {
  it('normalizes typed codes and rejects ambiguous characters', () => {
    expect(normalizePairingCode('s7cg-ysqy')).toBe('S7CGYSQY')
    expect(normalizePairingCode('S7CG YSQY')).toBe('S7CGYSQY')
    expect(normalizePairingCode('S7CGYSQ0')).toBeNull()
    expect(normalizePairingCode('SHORT')).toBeNull()
    expect(normalizePairingCode(42)).toBeNull()
  })

  it('bounds device names and strips control characters', () => {
    expect(normalizeDeviceName('  Caja\u0007  2 ')).toBe('Caja 2')
    expect(normalizeDeviceName('x')).toBeNull()
    expect(normalizeDeviceName('a'.repeat(61))).toBeNull()
  })

  it('recognizes loopback addresses only', () => {
    expect(isLoopbackIp('127.0.0.1')).toBe(true)
    expect(isLoopbackIp('::ffff:127.0.0.1')).toBe(true)
    expect(isLoopbackIp('::1')).toBe(true)
    expect(isLoopbackIp('192.168.10.11')).toBe(false)
    expect(isLoopbackIp(null)).toBe(false)
  })
})

describe('DevicePairingService', () => {
  it('pairs a device with a single-use code and stores only hashes', async () => {
    const { service, repository } = setup()
    const { code, ttlSeconds } = await service.createCode(STORE, ADMIN, '127.0.0.1')

    expect(code).toMatch(/^[A-Z2-9]{8}$/)
    expect(ttlSeconds).toBe(600)
    expect(repository.codes[0].codeHash).toBe(sha256(code))

    const { device, secret } = await service.pair({ code, name: 'Tablet entrada', origin: network() })

    expect(device).toMatchObject({ idStore: STORE, name: 'Tablet entrada', pairedBy: ADMIN })
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(repository.devices[0].secretHash).toBe(sha256(secret))

    await expect(service.pair({ code, name: 'Otra', origin: network() })).rejects.toMatchObject({ code: 'INVALID_CODE' })
  })

  it('rejects an expired code', async () => {
    const { service, advance } = setup()
    const { code } = await service.createCode(STORE, ADMIN, null)

    advance(10 * 60_000 + 1)
    await expect(service.pair({ code, name: 'Caja', origin: network() })).rejects.toMatchObject({ code: 'INVALID_CODE' })
  })

  it('uses a readable default name when none is given', async () => {
    const { service } = setup()
    const { code } = await service.createCode(STORE, ADMIN, null)
    const { device } = await service.pair({ code, name: '', origin: network() })

    expect(device.name).toBe('Chrome en Android')
  })

  it('keeps one secret per browser across stores and one row per store', async () => {
    const { service, repository } = setup()
    const first = await service.pair({ code: (await service.createCode(STORE, ADMIN, null)).code, name: 'Caja', origin: network() })
    const second = await service.pair({ code: (await service.createCode(OTHER_STORE, ADMIN, null)).code, name: 'Caja B', origin: network(first.secret) })

    expect(second.secret).toBe(first.secret)
    expect(repository.devices.map(d => d.idStore)).toEqual([STORE, OTHER_STORE])
  })

  it('pairing again in the same store keeps the row and its sessions', async () => {
    const { service, repository, audit } = setup()
    const first = await service.pair({ code: (await service.createCode(STORE, ADMIN, null)).code, name: 'Caja', origin: network() })
    const again = await service.pair({ code: (await service.createCode(STORE, ADMIN, null)).code, name: 'Caja principal', origin: network(first.secret) })

    expect(again.device.id).toBe(first.device.id)
    expect(repository.devices).toHaveLength(1)
    expect(repository.devices[0].name).toBe('Caja principal')
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'DEVICE_PAIRED', metadata: expect.objectContaining({ deviceId: first.device.id, created: true }) }))
    expect(audit.record).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'DEVICE_PAIRED', metadata: { deviceId: first.device.id, name: 'Caja principal', created: false }
    }))
  })

  describe('sign-in gate', () => {
    it('admits anything while the store does not require pairing', async () => {
      const { service } = setup()

      await expect(service.admit(STORE, network())).resolves.toBeNull()
    })

    it('refuses an unpaired network device once required, never the server computer', async () => {
      const { service } = setup()

      await service.setRequired(STORE, true, ADMIN, server)
      await expect(service.admit(STORE, network())).rejects.toMatchObject({ code: 'DEVICE_NOT_PAIRED' })
      await expect(service.admit(STORE, network('forged-secret'))).rejects.toBeInstanceOf(DevicePairingError)
      await expect(service.admit(STORE, server)).resolves.toBeNull()
    })

    it('admits a paired device only in its own store', async () => {
      const { service } = setup()

      await service.setRequired(STORE, true, ADMIN, server)
      await service.setRequired(OTHER_STORE, true, ADMIN, server)
      const { device, secret } = await service.pair({ code: (await service.createCode(STORE, ADMIN, null)).code, name: 'Caja', origin: network() })

      await expect(service.admit(STORE, network(secret))).resolves.toBe(device.id)
      await expect(service.admit(OTHER_STORE, network(secret))).rejects.toMatchObject({ code: 'DEVICE_NOT_PAIRED' })
    })
  })

  it('revoking ends the sessions opened from the device and blocks it again', async () => {
    const { service, revokedFamilies, revokedTemporary, audit } = setup()

    await service.setRequired(STORE, true, ADMIN, server)
    const { device, secret } = await service.pair({ code: (await service.createCode(STORE, ADMIN, null)).code, name: 'Caja', origin: network() })

    await service.assertAllowed(STORE, network(secret))
    await service.linkSession(device.id, { familyId: 'family-1' })
    await service.linkSession(device.id, { temporarySessionId: 'temp-1' })

    const revoked = await service.revoke(STORE, device.id, ADMIN)

    // Who to tell in real time: the account behind the live session, and the browser's secret hash.
    expect(revoked).toEqual({ userIds: ['user-of-family-1'], secretHash: sha256(secret) })
    expect(revokedFamilies).toEqual(['family-1'])
    expect(revokedTemporary).toEqual(['temp-1'])
    // The cached positive lookup is dropped at once, not after the cache window.
    await expect(service.assertAllowed(STORE, network(secret))).rejects.toMatchObject({ code: 'DEVICE_NOT_PAIRED' })
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'DEVICE_REVOKED', metadata: expect.objectContaining({ sessions: 2, retry: false }) }))
    await expect(service.revoke(STORE, 'missing-device', ADMIN)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('a revocation interrupted while ending sessions can be retried and ends the rest', async () => {
    const { service, repository, revokedFamilies, revokedTemporary, audit } = setup()
    const { device } = await service.pair({ code: (await service.createCode(STORE, ADMIN, null)).code, name: 'Caja', origin: network() })
    const failing = new DevicePairingService({
      repository,
      audit,
      revokeFamily: async () => { throw new Error('SQLITE_BUSY') },
      revokeTemporarySession: async () => undefined,
      defaultName: () => 'x'
    })

    await service.linkSession(device.id, { familyId: 'family-1' })
    await service.linkSession(device.id, { temporarySessionId: 'temp-1' })
    await expect(failing.revoke(STORE, device.id, ADMIN)).rejects.toThrow('SQLITE_BUSY')
    expect(repository.devices[0].revokedAt).not.toBeNull()

    await service.revoke(STORE, device.id, ADMIN)

    expect(revokedFamilies).toEqual(['family-1'])
    expect(revokedTemporary).toEqual(['temp-1'])
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'DEVICE_REVOKED', metadata: expect.objectContaining({ retry: true }) }))
    // Another store still cannot touch it.
    await expect(service.revoke(OTHER_STORE, device.id, ADMIN)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('a failed last-seen write never fails the sign-in, and status does not write', async () => {
    const { service, repository } = setup()
    const { device, secret } = await service.pair({ code: (await service.createCode(STORE, ADMIN, null)).code, name: 'Caja', origin: network() })

    await service.status(STORE, network(secret))
    expect(repository.touched).toEqual([])
    repository.touch = async () => { throw new Error('SQLITE_BUSY') }
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)

    await expect(service.admit(STORE, network(secret))).resolves.toBe(device.id)
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })

  it('does not revoke or rename devices of another store', async () => {
    const { service } = setup()
    const { device } = await service.pair({ code: (await service.createCode(STORE, ADMIN, null)).code, name: 'Caja', origin: network() })

    await expect(service.revoke(OTHER_STORE, device.id, ADMIN)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(service.rename(OTHER_STORE, device.id, 'Robada', ADMIN)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('does not let an unpaired network device turn the requirement on (self lockout)', async () => {
    const { service } = setup()

    await expect(service.setRequired(STORE, true, ADMIN, network())).rejects.toMatchObject({ code: 'SELF_LOCKOUT' })
    const { secret } = await service.pair({ code: (await service.createCode(STORE, ADMIN, null)).code, name: 'Caja', origin: network() })

    await expect(service.setRequired(STORE, true, ADMIN, network(secret))).resolves.toBe(true)
    await expect(service.setRequired(STORE, false, ADMIN, network())).resolves.toBe(false)
  })

  it('reports the status the login and access pages need', async () => {
    const { service } = setup()

    await service.setRequired(STORE, true, ADMIN, server)
    await expect(service.status(STORE, network())).resolves.toEqual({ isServer: false, required: true, paired: false, deviceName: null })
    await expect(service.status(STORE, server)).resolves.toMatchObject({ isServer: true, paired: true })
  })

  it('links a browser session to every active row of its secret, once', async () => {
    const { service, repository } = setup()
    const { code } = await service.createCode('store-a', 'admin', null)
    const { device, secret } = await service.pair({ code, name: 'Caja', origin: network() })

    await service.linkBrowserSession(network(secret), 'family-9')
    await service.linkBrowserSession(network(secret), 'family-9')
    await service.linkBrowserSession(network(null), 'family-10')

    expect(repository.sessions).toEqual([{ pairedDeviceId: device.id, familyId: 'family-9' }])
    expect((await service.activeUsers('store-a', [device.id])).get(device.id)).toEqual([
      expect.objectContaining({ userId: 'user-of-family-9', temporary: false })
    ])
  })

  it('an account that switched to another store is no longer in use on this store\'s device', async () => {
    const { service } = setup()
    const { code } = await service.createCode('store-a', 'admin', null)
    const { device, secret } = await service.pair({ code, name: 'Celular', origin: network() })

    await service.linkBrowserSession(network(secret), 'family-9')
    // Unknown store (e.g. after a restart): still listed.
    expect((await service.activeUsers('store-a', [device.id])).get(device.id)).toHaveLength(1)
    service.notePresence(network(secret), 'user-of-family-9', 'store-own')
    expect((await service.activeUsers('store-a', [device.id])).get(device.id)).toEqual([])
    service.notePresence(network(secret), 'user-of-family-9', 'store-a')
    expect((await service.activeUsers('store-a', [device.id])).get(device.id)).toHaveLength(1)
  })

  it('remembers the store per account and browser to tell a switch from a first sight', () => {
    const { service } = setup()

    expect(service.rememberStore(network('s'.repeat(43)), 'u1', 'own')).toBeUndefined()
    expect(service.rememberStore(network('s'.repeat(43)), 'u1', 'own')).toBe('own')
    expect(service.rememberStore(network('s'.repeat(43)), 'u1', 'employer')).toBe('own')
    // Another account, or another browser, is tracked apart.
    expect(service.rememberStore(network('s'.repeat(43)), 'u2', 'employer')).toBeUndefined()
    expect(service.rememberStore(network(null), 'u1', 'employer')).toBeUndefined()
  })
})
