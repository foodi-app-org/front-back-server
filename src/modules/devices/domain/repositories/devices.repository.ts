import { Device } from '../entities/devices.entity'

/** Fields refreshed each time a known device signs in again. */
export type DeviceSeenPatch = Pick<Device, 'deviceName' | 'type' | 'shortName' | 'platform' | 'version' | 'family' | 'os' | 'model' | 'ip' | 'isBot'>

export interface DeviceAccount {
  name: string | null
  email: string | null
}

export interface DeviceRepository {
  create(device: Device): Promise<Device | null>

  /** Most recently used devices first, at most `limit`; only those of `userId` when given. */
  getAll(limit: number, userId?: string): Promise<Device[] | null>

  /** Display name and email of the accounts that signed in on the devices. */
  accountsOf(userIds: string[]): Promise<Map<string, DeviceAccount>>

  findByDeviceId(deviceId: string): Promise<Device | null>

  /** The device registered by `userId` (null: anonymous) with the client fingerprint `deviceId`. */
  findByDeviceAndUser(deviceId: string, userId: string | null): Promise<Device | null>

  /** Refreshes the client details and the last access (`updatedAt`) of a known device. */
  markSeen(dId: string, patch: DeviceSeenPatch): Promise<void>
}
