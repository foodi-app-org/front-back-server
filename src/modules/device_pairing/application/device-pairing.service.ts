import {
 createHash, randomBytes, randomInt, randomUUID
} from 'node:crypto'

import type { SecurityAuditPort } from '../../auth/domain/ports/security-audit.port'
import {
  DEVICE_NOT_PAIRED_MESSAGE,
  DEVICE_SECRET_PATTERN,
  type DeviceOrigin,
  DevicePairingError,
  normalizeDeviceName,
  normalizePairingCode,
  PAIRED_DEVICES_LIST_LIMIT,
  type PairedDevice,
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  PAIRING_TTL_MINUTES
} from '../domain/device-pairing'
import type {
  ActiveDeviceUser,
  DevicePairingRepository,
  DeviceSessionRef
} from '../domain/device-pairing.repository'

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

const newCode = (): string =>
  Array.from({ length: PAIRING_CODE_LENGTH }, () => PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)]).join('')

export interface DevicePairingDeps {
  repository: DevicePairingRepository
  audit: SecurityAuditPort
  /** Ends a refresh-token family (sessions opened from a revoked device). */
  revokeFamily: (familyId: string) => Promise<void>
  /** Ends a temporary employee session opened from a revoked device. */
  revokeTemporarySession: (sessionId: string, context: { actorId: string, idStore: string }) => Promise<void>
  /** Readable default name from the User-Agent ("Chrome en Android"). */
  defaultName: (userAgent: string | null) => string
  now?: () => Date
  /** Seconds a positive/negative lookup is reused (per-request checks). */
  cacheSeconds?: number
}

export interface RevokedDevice {
  /** Accounts that had a live session on the device. */
  userIds: string[]
  /** Identifies the browser's real-time connection (null if unknown). */
  secretHash: string | null
}

/** Hash of a device cookie as stored (null when it is not a device secret). */
export const deviceSecretHash = (secret: unknown): string | null =>
  typeof secret === 'string' && DEVICE_SECRET_PATTERN.test(secret) ? sha256(secret) : null

export interface DeviceStatus {
  isServer: boolean
  required: boolean
  paired: boolean
  deviceName: string | null
}

export interface PairResult {
  device: PairedDevice
  /** Goes only into the HttpOnly cookie; never shown nor stored in clear. */
  secret: string
  /** The redeemed code: the screen that showed it hides it at once. */
  codeId: string
}

/**
 * Pairing codes, paired devices and the per-store requirement.
 * Every query is scoped by store; the code is stored hashed and used once.
 */
export class DevicePairingService {
  private readonly now: () => Date

  private readonly ttlMs: number

  private readonly requiredCache = new Map<string, { value: boolean, at: number }>()

  private readonly deviceCache = new Map<string, { value: string | null, at: number }>()

  /**
   * Store each account is using in each paired browser (secret hash → user → store), from the
   * operations it runs. Memory only: after a restart nothing is known and nobody is filtered out.
   */
  private readonly presence = new Map<string, Map<string, { idStore: string, at: number }>>()

  /** Last store each account used from each browser (cookie, or address + browser when unpaired). */
  private readonly lastStore = new Map<string, string>()

  constructor (private readonly deps: DevicePairingDeps) {
    this.now = deps.now ?? (() => new Date())
    this.ttlMs = (deps.cacheSeconds ?? 15) * 1000
  }

  private fresh<T> (cache: Map<string, { value: T, at: number }>, key: string): { value: T } | null {
    const hit = cache.get(key)

    if (!hit || this.now().getTime() - hit.at > this.ttlMs) return null

    return { value: hit.value }
  }

  private forget (idStore: string): void {
    this.requiredCache.delete(idStore)
    for (const key of this.deviceCache.keys()) if (key.startsWith(`${idStore}:`)) this.deviceCache.delete(key)
  }

  private secretHash (origin: DeviceOrigin): string | null {
    return origin.secret && DEVICE_SECRET_PATTERN.test(origin.secret) ? sha256(origin.secret) : null
  }

  async isRequired (idStore: string): Promise<boolean> {
    const hit = this.fresh(this.requiredCache, idStore)

    if (hit) return hit.value
    const value = await this.deps.repository.isRequired(idStore)

    this.requiredCache.set(idStore, { value, at: this.now().getTime() })

    return value
  }

  /**
   * Active paired device of this browser in the store, or null. The last-seen write is best effort:
   * it never fails a sign-in or a check, and read-only callers (status) skip it.
   */
  async deviceOf (idStore: string, origin: DeviceOrigin, options: { touch?: boolean } = {}): Promise<PairedDevice | null> {
    const hash = this.secretHash(origin)

    if (!hash) return null
    const device = await this.deps.repository.findActive(idStore, hash)

    if (device && options.touch !== false) {
      await this.deps.repository.touch(device.id, this.now(), origin.ip).catch((error: unknown) => {
        console.error('[DevicePairing] last-seen not updated:', error instanceof Error ? error.message : error)
      })
    }

    return device
  }

  /** Cached id lookup for per-request checks (GraphQL): revocation applies within cacheSeconds. */
  private async deviceIdOf (idStore: string, origin: DeviceOrigin): Promise<string | null> {
    const hash = this.secretHash(origin)

    if (!hash) return null
    const key = `${idStore}:${hash}`
    const hit = this.fresh(this.deviceCache, key)

    if (hit) return hit.value
    const device = await this.deviceOf(idStore, origin)

    this.deviceCache.set(key, { value: device?.id ?? null, at: this.now().getTime() })

    return device?.id ?? null
  }

  async status (idStore: string, origin: DeviceOrigin): Promise<DeviceStatus> {
    const required = await this.isRequired(idStore)

    if (origin.isServer) return { isServer: true, required, paired: true, deviceName: null }
    const device = await this.deviceOf(idStore, origin, { touch: false })

    return { isServer: false, required, paired: Boolean(device), deviceName: device?.name ?? null }
  }

  /**
   * Sign-in gate. Returns the paired device to link the new session to (null on the server
   * computer or an unpaired device of a store that does not require pairing).
   */
  async admit (idStore: string, origin: DeviceOrigin): Promise<string | null> {
    if (origin.isServer) return null
    const device = await this.deviceOf(idStore, origin)

    if (device) return device.id
    if (await this.isRequired(idStore)) throw new DevicePairingError('DEVICE_NOT_PAIRED', DEVICE_NOT_PAIRED_MESSAGE)

    return null
  }

  /** Per-request check of an open session (GraphQL operations on a store). */
  async assertAllowed (idStore: string, origin: DeviceOrigin): Promise<void> {
    if (origin.isServer || !await this.isRequired(idStore)) return
    if (!await this.deviceIdOf(idStore, origin)) throw new DevicePairingError('DEVICE_NOT_PAIRED', DEVICE_NOT_PAIRED_MESSAGE)
  }

  async linkSession (pairedDeviceId: string | null, ref: DeviceSessionRef): Promise<void> {
    if (pairedDeviceId) await this.deps.repository.linkSession(pairedDeviceId, ref)
  }

  /**
   * Links an account session (refresh family) to every active row of this browser, whatever store
   * it was opened in: a session started in another store, then used here after pairing, is still
   * this device's session (revoking the device ends it; the device list shows who is using it).
   */
  async linkBrowserSession (origin: DeviceOrigin, familyId: string): Promise<void> {
    const hash = this.secretHash(origin)

    if (!hash) return
    for (const id of await this.deps.repository.activeIdsOfSecret(hash)) {
      await this.deps.repository.linkSession(id, { familyId })
    }
  }

  /** Accounts that signed in on this store from the main computer (the server), most recent first. */
  async mainComputerUsers (idStore: string, isServerAddress: (ip: string | null) => boolean): Promise<ActiveDeviceUser[]> {
    if (!idStore) return []

    return await this.deps.repository.signInsFrom(idStore, isServerAddress, 5)
  }

  /** Accounts with a live session on each device of the store (device list, polled). */
  async accountOf (userId: string): Promise<{ name: string | null, email: string | null } | null> {
    return await this.deps.repository.accountOf(userId)
  }

  /** How a sign-in device is named for `idStore`: its paired name, the main computer, or the browser. */
  async describeDevice (idStore: string, origin: DeviceOrigin): Promise<{ deviceName: string, paired: boolean }> {
    if (origin.isServer) return { deviceName: 'Equipo principal', paired: false }
    const hash = this.secretHash(origin)
    const device = hash ? await this.deps.repository.findActive(idStore, hash) : null

    return device ? { deviceName: device.name, paired: true } : { deviceName: this.deps.defaultName(origin.userAgent), paired: false }
  }

  /**
   * Remembers that the account works in `idStore` from this browser and returns the store it was
   * in before (undefined when unknown: first sight, or after a restart). Memory only, bounded.
   */
  rememberStore (origin: DeviceOrigin, userId: string, idStore: string): string | undefined {
    const browser = this.secretHash(origin) ?? `${origin.ip ?? ''}|${origin.userAgent ?? ''}`
    const key = `${userId}\u0000${browser}`
    const previous = this.lastStore.get(key)

    if (previous !== idStore) {
      this.lastStore.delete(key)
      if (this.lastStore.size >= 5_000) this.lastStore.delete(this.lastStore.keys().next().value as string)
      this.lastStore.set(key, idStore)
    }

    return previous
  }

  /** An account ran an operation in `idStore` from this browser (switching stores moves it). */
  notePresence (origin: DeviceOrigin, userId: string, idStore: string): void {
    const hash = this.secretHash(origin)

    if (!hash || !userId || !idStore) return
    const users = this.presence.get(hash) ?? new Map<string, { idStore: string, at: number }>()

    users.set(userId, { idStore, at: this.now().getTime() })
    this.presence.set(hash, users)
  }

  /**
   * Accounts with a live session on each device of the store (device list, polled). An account
   * whose browser is now working in another store (it switched) is not "in use" here.
   */
  async activeUsers (idStore: string, deviceIds: string[]): Promise<Map<string, ActiveDeviceUser[]>> {
    if (!idStore) return new Map()
    const [active, hashes] = await Promise.all([
      this.deps.repository.activeUsers(deviceIds, this.now()),
      this.deps.repository.secretHashesOf(deviceIds)
    ])

    for (const [deviceId, users] of active) {
      const seen = this.presence.get(hashes.get(deviceId) ?? '')

      if (!seen) continue
      active.set(deviceId, users.filter(user => {
        const where = seen.get(user.userId)

        return !where || where.idStore === idStore
      }))
    }

    return active
  }

  async createCode (idStore: string, actorId: string, ip: string | null): Promise<{ id: string, code: string, expiresAt: Date, ttlSeconds: number }> {
    const code = newCode()
    const ttlSeconds = PAIRING_TTL_MINUTES * 60
    const expiresAt = new Date(this.now().getTime() + ttlSeconds * 1000)
    const id = randomUUID()

    await this.deps.repository.createCode({ id, idStore, codeHash: sha256(code), createdBy: actorId, expiresAt })
    await this.deps.audit.record({ type: 'DEVICE_PAIRING_CODE_CREATED', actorId, userId: actorId, idStore, ip })

    return { id, code, expiresAt, ttlSeconds }
  }

  /**
   * Redeems a code from the device being admitted. A browser already paired to another store keeps
   * its secret (one cookie, one row per store).
   */
  async pair (input: { code: unknown, name: unknown, origin: DeviceOrigin }): Promise<PairResult> {
    const code = normalizePairingCode(input.code)

    if (!code) throw new DevicePairingError('INVALID_CODE', 'Código inválido o vencido.')
    const provided = input.name === undefined || input.name === null || input.name === ''
      ? this.deps.defaultName(input.origin.userAgent)
      : input.name
    const name = normalizeDeviceName(provided)

    if (!name) throw new DevicePairingError('INVALID_INPUT', 'El nombre del dispositivo debe tener entre 2 y 60 caracteres.')

    const currentHash = this.secretHash(input.origin)
    const reuse = currentHash !== null && await this.deps.repository.isKnownSecret(currentHash)
    const secret = reuse ? String(input.origin.secret) : randomBytes(32).toString('base64url')
    const redeemed = await this.deps.repository.redeemCode({
      codeHash: sha256(code),
      now: this.now(),
      deviceId: randomUUID(),
      name,
      secretHash: reuse ? String(currentHash) : sha256(secret),
      userAgent: input.origin.userAgent?.slice(0, 300) ?? null,
      ip: input.origin.ip
    })

    if (!redeemed) throw new DevicePairingError('INVALID_CODE', 'Código inválido o vencido.')
    const { code: consumed, device } = redeemed

    this.forget(consumed.idStore)
    // Also when the browser was already paired here (row kept, renamed): every redeemed code is audited.
    await this.deps.audit.record({
      type: 'DEVICE_PAIRED',
      actorId: consumed.createdBy,
      idStore: consumed.idStore,
      ip: input.origin.ip,
      metadata: { deviceId: device.id, name, created: redeemed.created }
    })

    return { device, secret, codeId: consumed.id }
  }

  async list (idStore: string): Promise<PairedDevice[]> {
    return await this.deps.repository.list(idStore, PAIRED_DEVICES_LIST_LIMIT)
  }

  async rename (idStore: string, id: string, rawName: unknown, actorId: string): Promise<void> {
    const name = normalizeDeviceName(rawName)

    if (!name) throw new DevicePairingError('INVALID_INPUT', 'El nombre del dispositivo debe tener entre 2 y 60 caracteres.')
    if (!await this.deps.repository.rename(idStore, id, name)) throw new DevicePairingError('NOT_FOUND', 'El dispositivo no existe o fue revocado.')
    await this.deps.audit.record({ type: 'DEVICE_RENAMED', actorId, idStore, metadata: { deviceId: id, name } })
  }

  /**
   * Revokes the device in this store and ends the sessions linked to it: those signed in or redeemed
   * (employee QR) in this store from this device. Sessions the same browser opened in another store
   * are not linked here; they are stopped by the per-operation check when that store requires pairing.
   * Retrying on a device already revoked in this store ends again whatever an interrupted run left
   * open (ending a session is idempotent).
   */
  /**
   * Revokes the device and ends its sessions. Returns who was signed in on it and its secret hash,
   * so the caller can tell that browser in real time (it then leaves without waiting for a reload).
   */
  async revoke (idStore: string, id: string, actorId: string): Promise<RevokedDevice> {
    // Read before cutting: afterwards no session is live any more.
    const [before, hashes] = await Promise.all([
      this.deps.repository.activeUsers([id], this.now()).catch(() => new Map<string, ActiveDeviceUser[]>()),
      this.deps.repository.secretHashesOf([id]).catch(() => new Map<string, string>())
    ])
    const outcome = await this.deps.repository.revoke(idStore, id, actorId, this.now())

    if (!outcome) throw new DevicePairingError('NOT_FOUND', 'El dispositivo no existe o ya fue revocado.')
    this.forget(idStore)
    const sessions = await this.deps.repository.sessionsOf(id)

    for (const familyId of sessions.familyIds) await this.deps.revokeFamily(familyId)
    for (const sessionId of sessions.temporarySessionIds) await this.deps.revokeTemporarySession(sessionId, { actorId, idStore })
    await this.deps.audit.record({
      type: 'DEVICE_REVOKED',
      actorId,
      idStore,
      metadata: {
        deviceId: id,
        sessions: sessions.familyIds.length + sessions.temporarySessionIds.length,
        retry: outcome === 'ALREADY_REVOKED'
      }
    })
    const hash = hashes.get(id) ?? null

    // Forget where that browser was working: it is no longer this store's device.
    if (hash) this.presence.delete(hash)

    return { userIds: [...new Set((before.get(id) ?? []).map(user => user.userId))], secretHash: hash }
  }

  /**
   * Turning the requirement on from a network device that is not paired would lock the
   * administrator out at the next sign-in: it must be paired first, or done on the server computer.
   */
  async setRequired (idStore: string, required: boolean, actorId: string, origin: DeviceOrigin): Promise<boolean> {
    if (required && !origin.isServer && !await this.deviceOf(idStore, origin)) {
      throw new DevicePairingError(
        'SELF_LOCKOUT',
        'Vincula primero este dispositivo, o actívalo desde el equipo principal: si no, no podrías volver a ingresar desde aquí.'
      )
    }
    await this.deps.repository.setRequired(idStore, required, actorId, this.now())
    this.forget(idStore)
    await this.deps.audit.record({ type: 'DEVICE_PAIRING_REQUIREMENT_CHANGED', actorId, idStore, ip: origin.ip, metadata: { required } })

    return required
  }
}
