import { Device } from '../../domain/entities/devices.entity'
import { DeviceRepository } from '../../domain/repositories/devices.repository'

/** Upper bound of devices listed: the screen shows the recent ones, never the whole history. */
export const DEVICES_LIST_LIMIT = 50
/**
 * Rows read before deduplicating by fingerprint: one row per (deviceId, userId), so a shared browser
 * takes several rows. Reading only DEVICES_LIST_LIMIT rows would list fewer distinct devices.
 */
export const DEVICES_FETCH_LIMIT = DEVICES_LIST_LIMIT * 4

export class GetAllDevicesUseCase {
  constructor(
    private readonly deviceRepository: DeviceRepository
  ) {}

  /**
   * Most recently used devices first, one entry per browser fingerprint.
   * The repository holds one row per (deviceId, userId); the same browser used by two users is listed once.
   */
  async execute(): Promise<Device[] | null> {
    const rows = await this.deviceRepository.getAll(DEVICES_FETCH_LIMIT)
    if (!rows) return rows
    const seen = new Set<string>()
    return rows.filter(device => {
      if (seen.has(device.deviceId)) return false
      seen.add(device.deviceId)
      return true
    }).slice(0, DEVICES_LIST_LIMIT)
  }
}
