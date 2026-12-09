import { Device } from '../../domain/entities/devices.entity'
import { DeviceRepository } from '../../domain/repositories/devices.repository'

/** Upper bound of devices listed: the screen shows the recent ones, never the whole history. */
export const DEVICES_LIST_LIMIT = 50

export class GetAllDevicesUseCase {
  constructor(
    private readonly deviceRepository: DeviceRepository
  ) {}

  /** Most recently used devices first. */
  async execute(): Promise<Device[] | null> {
    return await this.deviceRepository.getAll(DEVICES_LIST_LIMIT)
  }
}
