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

/** Tells whether an address belongs to the computer that runs the server (loopback or one of its own). */
export type IsServerAddress = (ip: string | null | undefined) => boolean

export class GetAllDevicesUseCase {
  constructor(
    private readonly deviceRepository: DeviceRepository,
    private readonly isServerAddress: IsServerAddress = () => false
  ) {}

  /**
   * Identity of a listed entry. A browser keeps its device id per origin, so the same browser on the
   * server's own computer has one id per address it was opened with (localhost, 127.0.0.1, the LAN
   * address): those entries are the same program on the same computer and count once per account.
   * Any other device is told apart by its id (two phones of the same model stay two entries).
   */
  private keyOf(device: Device): string {
    const account = device.userId ?? ''

    if (this.isServerAddress(device.ip)) return `server\u0000${device.deviceName}\u0000${account}`

    return `${device.deviceId}\u0000${account}`
  }

  /**
   * Most recently used first, one entry per browser fingerprint and account: the same browser used
   * by two people is listed twice, each with who signed in. An employee only sees their own devices
   * (only the asking browser when it says which); a viewer without an account sees none.
   */
  async execute(viewer: DevicesViewer): Promise<ListedDevice[] | null> {
    if (!viewer.isOwner && !viewer.userId) return []
    const rows = await this.deviceRepository.getAll(DEVICES_FETCH_LIMIT, viewer.isOwner ? undefined : viewer.userId ?? undefined)

    if (!rows) return rows
    const scoped = !viewer.isOwner && viewer.deviceId ? rows.filter(device => device.deviceId === viewer.deviceId) : rows
    // Most recent entry of each identity; the asking browser's own entry wins inside its group, so
    // the screen can still mark it as "this device".
    const byKey = new Map<string, Device>()

    for (const device of scoped) {
      const key = this.keyOf(device)
      const kept = byKey.get(key)

      if (!kept) { byKey.set(key, device); continue }
      // Rows come most recent first: the group's last access is the first one seen.
      if (viewer.deviceId && device.deviceId === viewer.deviceId && kept.deviceId !== viewer.deviceId) {
        byKey.set(key, Object.assign(device, { updatedAt: kept.updatedAt }))
      }
    }
    const list = scoped.filter(device => byKey.get(this.keyOf(device)) === device).slice(0, DEVICES_LIST_LIMIT)
    const accounts = await this.deviceRepository.accountsOf([...new Set(list.map(d => d.userId).filter((id): id is string => Boolean(id)))])

    return list.map(device => Object.assign(device, {
      userName: device.userId ? accounts.get(device.userId)?.name ?? null : null,
      userEmail: device.userId ? accounts.get(device.userId)?.email ?? null : null
    }))
  }
}
