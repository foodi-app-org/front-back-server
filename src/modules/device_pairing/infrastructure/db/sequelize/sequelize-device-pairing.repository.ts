import { randomUUID } from 'node:crypto'

import { Op } from 'sequelize'

import { models } from '../../../../../shared/infrastructure/db/sequelize/orm/models'
import { connect } from '../../../../../shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '../../../../../shared/utils/tenant.utils'
import type { PairedDevice } from '../../../domain/device-pairing'
import type {
  ActiveDeviceUser,
  DevicePairingRepository,
  DeviceSessionRef,
  NewPairingCode,
  RedeemedPairingCode,
  RedeemPairingCode,
  RevokeOutcome
} from '../../../domain/device-pairing.repository'
import type { SequelizePairedDeviceModel } from './device-pairing.models'

const SCHEMA = 'public'
const codes = () => models.DevicePairingCode.schema(SCHEMA)
const devices = () => models.PairedDevice.schema(SCHEMA)
const sessions = () => models.PairedDeviceSession.schema(SCHEMA)
const settings = () => models.DevicePairingSettings.schema(SCHEMA)
const refreshTokens = () => models.RefreshToken.schema(SCHEMA)
const temporarySessions = () => models.TemporarySession.schema(SCHEMA)
const users = () => models.User.schema(SCHEMA)
/** Sign-in register of a store (devices module): browser, account, address and last access. */
const storeSignIns = (idStore: string) => models.Device.schema(getTenantName(idStore))
/** Rows scanned for the main computer: the register is small (one row per browser and account). */
const SIGN_IN_SCAN = 200
/** Columns returned to the application: never the secret hash. */
const DEVICE_ATTRIBUTES = ['id', 'idStore', 'name', 'pairedBy', 'userAgent', 'lastSeenAt', 'lastIp', 'revokedAt', 'revokedBy', 'createdAt']
const toDevice = (row: SequelizePairedDeviceModel): PairedDevice => ({
  id: row.id,
  idStore: row.idStore,
  name: row.name,
  pairedBy: row.pairedBy ?? null,
  userAgent: row.userAgent ?? null,
  lastSeenAt: row.lastSeenAt ? new Date(row.lastSeenAt) : null,
  lastIp: row.lastIp ?? null,
  revokedAt: row.revokedAt ? new Date(row.revokedAt) : null,
  revokedBy: row.revokedBy ?? null,
  createdAt: new Date(row.createdAt)
})
/** Writes a last-seen at most once a minute per device: sign-ins and checks stay read-mostly. */
const TOUCH_INTERVAL_MS = 60_000

export class SequelizeDevicePairingRepository implements DevicePairingRepository {
  async createCode (code: NewPairingCode): Promise<void> {
    await codes().create({ ...code, usedAt: null, pairedDeviceId: null })
  }

  async redeemCode (input: RedeemPairingCode): Promise<RedeemedPairingCode | null> {
    return await connect().transaction(async transaction => {
      // Conditional update first: it takes the write lock at once (no read-then-upgrade race on
      // SQLite) and, of two concurrent redemptions, only one changes the row (codeHash is unique).
      const [changed] = await codes().update(
        { usedAt: input.now },
        { where: { codeHash: input.codeHash, usedAt: null, expiresAt: { [Op.gt]: input.now } }, transaction }
      )

      if (changed !== 1) return null
      const row = await codes().findOne({ attributes: ['id', 'idStore', 'createdBy'], where: { codeHash: input.codeHash }, transaction })

      if (!row) return null
      const code = { id: row.id, idStore: row.idStore, createdBy: row.createdBy }
      // Already paired in this store: keep that row (and its sessions), only take the new name.
      const previous = await devices().findOne({
        attributes: DEVICE_ATTRIBUTES,
        where: { idStore: code.idStore, secretHash: input.secretHash, revokedAt: null },
        transaction
      })
      let device: PairedDevice

      if (previous) {
        await devices().update({ name: input.name }, { where: { id: previous.id }, transaction })
        device = { ...toDevice(previous), name: input.name }
      } else {
        device = toDevice(await devices().create({
          id: input.deviceId,
          idStore: code.idStore,
          name: input.name,
          secretHash: input.secretHash,
          pairedBy: code.createdBy,
          userAgent: input.userAgent,
          lastSeenAt: input.now,
          lastIp: input.ip,
          revokedAt: null,
          revokedBy: null,
          createdAt: input.now
        }, { transaction }))
      }
      await codes().update({ pairedDeviceId: device.id }, { where: { id: code.id }, transaction })

      return { code, device, created: !previous }
    })
  }

  async isKnownSecret (secretHash: string): Promise<boolean> {
    return await devices().count({ where: { secretHash, revokedAt: null } }) > 0
  }

  async findActive (idStore: string, secretHash: string): Promise<PairedDevice | null> {
    const row = await devices().findOne({ attributes: DEVICE_ATTRIBUTES, where: { idStore, secretHash, revokedAt: null } })

    return row ? toDevice(row) : null
  }

  async touch (id: string, now: Date, ip: string | null): Promise<void> {
    await devices().update(
      { lastSeenAt: now, lastIp: ip },
      {
        where: {
          id,
          [Op.or]: [{ lastSeenAt: null }, { lastSeenAt: { [Op.lt]: new Date(now.getTime() - TOUCH_INTERVAL_MS) } }]
        }
      }
    )
  }

  async list (idStore: string, limit: number): Promise<PairedDevice[]> {
    // Active first, then the most recent revocations.
    const rows = await devices().findAll({
      attributes: DEVICE_ATTRIBUTES,
      where: { idStore },
      order: [['createdAt', 'DESC'], ['id', 'ASC']],
      limit
    })

    return rows.map(toDevice).sort((a, b) => Number(a.revokedAt !== null) - Number(b.revokedAt !== null))
  }

  async rename (idStore: string, id: string, name: string): Promise<boolean> {
    const [changed] = await devices().update({ name }, { where: { id, idStore, revokedAt: null } })

    return changed === 1
  }

  async revoke (idStore: string, id: string, actorId: string, now: Date): Promise<RevokeOutcome> {
    const [changed] = await devices().update({ revokedAt: now, revokedBy: actorId }, { where: { id, idStore, revokedAt: null } })

    if (changed === 1) return 'REVOKED'

    return await devices().count({ where: { id, idStore, revokedAt: { [Op.ne]: null } } }) > 0 ? 'ALREADY_REVOKED' : null
  }

  async linkSession (pairedDeviceId: string, ref: DeviceSessionRef): Promise<void> {
    const familyId = 'familyId' in ref ? ref.familyId : null
    const temporarySessionId = 'temporarySessionId' in ref ? ref.temporarySessionId : null
    const where = familyId ? { pairedDeviceId, familyId } : { pairedDeviceId, temporarySessionId }

    // Refreshes link the same family again and again: one row per (device, session).
    if (await sessions().findOne({ attributes: ['id'], where })) return
    await sessions().create({ id: randomUUID(), pairedDeviceId, familyId, temporarySessionId })
  }

  async accountOf (userId: string): Promise<{ name: string | null, email: string | null } | null> {
    const row = await users().findOne({ attributes: ['name', 'email'], where: { id: userId } })

    return row ? { name: row.name ?? null, email: row.email ?? null } : null
  }

  async secretHashesOf (deviceIds: string[]): Promise<Map<string, string>> {
    if (deviceIds.length === 0) return new Map()
    const rows = await devices().findAll({ attributes: ['id', 'secretHash'], where: { id: { [Op.in]: deviceIds } } })

    return new Map(rows.map(row => [row.id, row.secretHash]))
  }

  async activeIdsOfSecret (secretHash: string): Promise<string[]> {
    const rows = await devices().findAll({ attributes: ['id'], where: { secretHash, revokedAt: null } })

    return rows.map(row => row.id)
  }

  async signInsFrom (idStore: string, isAddress: (ip: string | null) => boolean, limit: number): Promise<ActiveDeviceUser[]> {
    const rows = await storeSignIns(idStore).findAll({
      attributes: ['userId', 'ip', 'updatedAt'],
      where: { userId: { [Op.ne]: null } },
      order: [['updatedAt', 'DESC']],
      limit: SIGN_IN_SCAN
    })
    const latest = new Map<string, Date | null>()

    for (const row of rows) {
      const userId = row.userId ? String(row.userId) : ''

      if (!userId || latest.has(userId) || !isAddress(row.ip ?? null)) continue
      latest.set(userId, row.updatedAt ? new Date(row.updatedAt) : null)
      if (latest.size >= limit) break
    }
    if (latest.size === 0) return []
    const accounts = await users().findAll({ attributes: ['id', 'name', 'email'], where: { id: { [Op.in]: [...latest.keys()] } } })
    const accountOf = new Map(accounts.map(account => [String(account.id), account]))

    return [...latest.entries()].map(([userId, lastActiveAt]) => ({
      userId,
      name: accountOf.get(userId)?.name ?? null,
      email: accountOf.get(userId)?.email ?? null,
      temporary: false,
      lastActiveAt
    }))
  }

  async activeUsers (deviceIds: string[], now: Date): Promise<Map<string, ActiveDeviceUser[]>> {
    const result = new Map<string, ActiveDeviceUser[]>()

    if (deviceIds.length === 0) return result
    const links = await sessions().findAll({
      attributes: ['pairedDeviceId', 'familyId', 'temporarySessionId'],
      where: { pairedDeviceId: { [Op.in]: deviceIds } }
    })
    const familyIds = [...new Set(links.map(link => link.familyId).filter((id): id is string => Boolean(id)))]
    const temporaryIds = [...new Set(links.map(link => link.temporarySessionId).filter((id): id is string => Boolean(id)))]
    // Rotation keeps a single unrevoked token per family: that one is the live session.
    const tokens = familyIds.length === 0
      ? []
      : await refreshTokens().findAll({
        attributes: ['familyId', 'userId', 'lastUsedAt', 'createdAt'],
        where: { familyId: { [Op.in]: familyIds }, revokedAt: null, expiresAt: { [Op.gt]: now } }
      })
    const temporary = temporaryIds.length === 0
      ? []
      : await temporarySessions().findAll({
        attributes: ['id', 'userId', 'createdAt'],
        where: { id: { [Op.in]: temporaryIds }, revokedAt: null, expiresAt: { [Op.gt]: now } }
      })
    const userIds = [...new Set([...tokens.map(token => token.userId), ...temporary.map(session => session.userId)])]
    const accounts = userIds.length === 0
      ? []
      : await users().findAll({ attributes: ['id', 'name', 'email'], where: { id: { [Op.in]: userIds } } })
    const accountOf = new Map(accounts.map(account => [String(account.id), account]))
    const familyUser = new Map(tokens.map(token => [String(token.familyId), token]))
    const temporaryUser = new Map(temporary.map(session => [String(session.id), session]))

    for (const link of links) {
      const family = link.familyId ? familyUser.get(link.familyId) : undefined
      const session = link.temporarySessionId ? temporaryUser.get(link.temporarySessionId) : undefined
      const live = family ?? session

      if (!live) continue
      const account = accountOf.get(String(live.userId))
      const lastActive = family ? (family.lastUsedAt ?? family.createdAt) : session?.createdAt
      const entry: ActiveDeviceUser = {
        userId: String(live.userId),
        name: account?.name ?? null,
        email: account?.email ?? null,
        temporary: !family,
        lastActiveAt: lastActive ? new Date(lastActive) : null
      }
      const list = result.get(link.pairedDeviceId) ?? []
      const same = list.find(item => item.userId === entry.userId && item.temporary === entry.temporary)

      if (!same) list.push(entry)
      else if ((entry.lastActiveAt?.getTime() ?? 0) > (same.lastActiveAt?.getTime() ?? 0)) same.lastActiveAt = entry.lastActiveAt
      result.set(link.pairedDeviceId, list)
    }

    return result
  }

  async sessionsOf (pairedDeviceId: string): Promise<{ familyIds: string[], temporarySessionIds: string[] }> {
    const rows = await sessions().findAll({ attributes: ['familyId', 'temporarySessionId'], where: { pairedDeviceId } })

    return {
      familyIds: rows.map(row => row.familyId).filter((id): id is string => Boolean(id)),
      temporarySessionIds: rows.map(row => row.temporarySessionId).filter((id): id is string => Boolean(id))
    }
  }

  async isRequired (idStore: string): Promise<boolean> {
    try {
      const row = await settings().findOne({ attributes: ['requirePairing'], where: { idStore } })

      return Boolean(row?.requirePairing)
    } catch (error) {
      // Before the public migration ran nothing can require pairing; any other failure propagates.
      if (/no such table|does not exist/i.test(error instanceof Error ? error.message : '')) return false
      throw error
    }
  }

  async setRequired (idStore: string, required: boolean, actorId: string, now: Date): Promise<void> {
    const [changed] = await settings().update({ requirePairing: required, updatedBy: actorId, updatedAt: now }, { where: { idStore } })

    if (changed === 0) await settings().create({ idStore, requirePairing: required, updatedBy: actorId })
  }
}
