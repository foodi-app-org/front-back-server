import { Device } from '../../domain/entities/devices.entity'
import { DeviceRepository } from '../../domain/repositories/devices.repository'

/**
 * Input DTO to create a new Device
 */
export interface CreateDeviceDTO {
  userId?: string | null
  deviceId: string
  deviceName: string
  type?: string | null
  shortName?: string | null
  locationFormat?: string | null
  platform?: string | null
  version?: string | null
  family?: string | null
  os?: string | null
  model?: string | null
  ip?: string | null
  isBot?: boolean | null
  dState: number
}

/**
 * Use case responsible for creating a new Device
 */
export class CreateDeviceUseCase {
  constructor(
    private readonly deviceRepository: DeviceRepository
  ) { }

  /**
   * Executes the use case to create a new Device
   * @param input - device data
   * @returns The newly created Device or null if already exists
   */
  async execute(input: CreateDeviceDTO): Promise<Device | null> {
    // One row per browser fingerprint and user: signing in again refreshes it instead of
    // duplicating it, and two users on the same browser keep their own row.
    const existing = await this.deviceRepository.findByDeviceAndUser(input.deviceId, input.userId ?? null)
    if (existing) {
      const patch = {
        deviceName: input.deviceName,
        type: input.type,
        shortName: input.shortName,
        platform: input.platform,
        version: input.version,
        family: input.family,
        os: input.os,
        model: input.model,
        ip: input.ip,
        isBot: input.isBot
      }
      await this.deviceRepository.markSeen(existing.dId, patch)
      return Object.assign(existing, patch, { updatedAt: new Date() })
    }

    return await this.deviceRepository.create(new Device({
      userId: input.userId ?? null,
      deviceId: input.deviceId,
      deviceName: input.deviceName,
      type: input.type,
      shortName: input.shortName,
      locationFormat: input.locationFormat,
      platform: input.platform,
      version: input.version,
      family: input.family,
      os: input.os,
      model: input.model,
      ip: input.ip,
      isBot: input.isBot,
      dState: input.dState
    }))
  }
}
