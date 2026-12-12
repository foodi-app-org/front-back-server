import { UniqueConstraintError } from 'sequelize'

import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { Device } from '../../domain/entities/devices.entity'
import { DeviceAlreadyExistsError } from '../../domain/errors/device-already-exists.error'
import { DeviceRepository, DeviceSeenPatch } from '../../domain/repositories/devices.repository'

/** Columns read for a device: the GraphQL `DeviceUser` fields, never `SELECT *`. */
const DEVICE_ATTRIBUTES = [
  'dId', 'userId', 'deviceId', 'deviceName', 'type', 'shortName', 'locationFormat', 'platform', 'version',
  'family', 'os', 'model', 'ip', 'isBot', 'dState', 'createdAt', 'updatedAt'
]

const rethrow = (e: unknown): never => {
  throw new Error(e instanceof Error ? e.message : String(e))
}

export class SequelizeDeviceStoreRepository implements DeviceRepository {
  private readonly tenant: string = MigrationFolder.Public

  constructor(tenant: string) {
    this.tenant = tenant ?? MigrationFolder.Public
  }

  async create(device: Device): Promise<Device | null> {
    try {
      return await models.Device.schema(this.tenant).create({ ...device, createdAt: new Date() })
    } catch (e) {
      if (e instanceof UniqueConstraintError) throw new DeviceAlreadyExistsError()
      return rethrow(e)
    }
  }

  async getAll(limit: number): Promise<Device[] | null> {
    try {
      return await models.Device.schema(this.tenant).findAll({
        attributes: DEVICE_ATTRIBUTES,
        order: [['updatedAt', 'DESC'], ['dId', 'ASC']],
        limit
      })
    } catch (e) {
      return rethrow(e)
    }
  }

  async findByDeviceId(deviceId: string): Promise<Device | null> {
    try {
      return await models.Device.schema(this.tenant).findOne({
        attributes: DEVICE_ATTRIBUTES,
        where: { deviceId },
        order: [['updatedAt', 'DESC']]
      })
    } catch (e) {
      return rethrow(e)
    }
  }

  async findByDeviceAndUser(deviceId: string, userId: string | null): Promise<Device | null> {
    try {
      return await models.Device.schema(this.tenant).findOne({
        attributes: DEVICE_ATTRIBUTES,
        where: { deviceId, userId }
      })
    } catch (e) {
      return rethrow(e)
    }
  }

  async markSeen(dId: string, patch: DeviceSeenPatch): Promise<void> {
    try {
      await models.Device.schema(this.tenant).update({ ...patch, updatedAt: new Date() }, { where: { dId } })
    } catch (e) {
      rethrow(e)
    }
  }
}
