import { Device } from '../../domain/entities/devices.entity'
import { DeviceRepository } from '../../domain/repositories/devices.repository'

/** Upper bound of devices listed: the screen shows the recent ones, never the whole history. */
export const DEVICES_LIST_LIMIT = 50
/** Rows read before deduplicating by (fingerprint, account): legacy rows may repeat that pair. */
export const DEVICES_FETCH_LIMIT = DEVICES_LIST_LIMIT * 4

/** A device as listed: who signed in on it (owner view) next to the device data. */
export type ListedDevice = Device & { userName: string | null, userEmail: string | null }

export interface DevicesViewer {
  userId: string | null
  /** Store owner (superadmin): every account's devices. Otherwise only the viewer's own. */
  isOwner: boolean
  /** Browser asking (client fingerprint). An employee then sees only this browser's entry. */
  deviceId?: string | null
}

export class GetAllDevicesUseCase {
  constructor(
    private readonly deviceRepository: DeviceRepository
  ) {}

  /**
   * Most recently used first, one entry per browser fingerprint and account: the same browser used
   * by two people is listed twice, each with who signed in. An employee only sees their own devices
   * (only the asking browser when it says which); a viewer without an account sees none.
   */
  async execute(viewer: DevicesViewer): Promise<ListedDevice[] | null> {
    if (!viewer.isOwner && !viewer.userId) return []
    const rows = await this.deviceRepository.getAll(DEVICES_FETCH_LIMIT, viewer.isOwner ? undefined : viewer.userId ?? undefined)
    if (!rows) return rows
    const seen = new Set<string>()
    const scoped = !viewer.isOwner && viewer.deviceId ? rows.filter(device => device.deviceId === viewer.deviceId) : rows
    const list = scoped.filter(device => {
      const key = `${device.deviceId}\u0000${device.userId ?? ''}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    }).slice(0, DEVICES_LIST_LIMIT)
    const accounts = await this.deviceRepository.accountsOf([...new Set(list.map(d => d.userId).filter((id): id is string => Boolean(id)))])

    return list.map(device => Object.assign(device, {
      userName: device.userId ? accounts.get(device.userId)?.name ?? null : null,
      userEmail: device.userId ? accounts.get(device.userId)?.email ?? null : null
    }))
  }
}
