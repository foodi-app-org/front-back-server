import { DataTypes, Model } from 'sequelize'

import connect from '../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

export const DEVICE_PAIRING_CODE_TABLE = 'device_pairing_codes'
export const PAIRED_DEVICE_TABLE = 'paired_devices'
export const PAIRED_DEVICE_SESSION_TABLE = 'paired_device_sessions'
export const DEVICE_PAIRING_SETTINGS_TABLE = 'device_pairing_settings'

/** Single-use pairing code (public schema: redeemed before the store is known). Only its hash is kept. */
export class SequelizeDevicePairingCodeModel extends Model {
  declare id: string

  declare idStore: string

  declare codeHash: string

  declare createdBy: string

  declare expiresAt: Date

  declare usedAt: Date | null

  declare pairedDeviceId: string | null

  declare createdAt: Date
}

export const devicePairingCodeColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  codeHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  createdBy: { type: DataTypes.STRING(36), allowNull: false },
  expiresAt: { type: DataTypes.DATE, allowNull: false },
  usedAt: { type: DataTypes.DATE, allowNull: true },
  pairedDeviceId: { type: DataTypes.STRING(36), allowNull: true },
  createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW }
}

/** A device admitted in a store. One row per (store, browser); the browser keeps one secret cookie. */
export class SequelizePairedDeviceModel extends Model {
  declare id: string

  declare idStore: string

  declare name: string

  declare secretHash: string

  declare pairedBy: string | null

  declare userAgent: string | null

  declare lastSeenAt: Date | null

  declare lastIp: string | null

  declare revokedAt: Date | null

  declare revokedBy: string | null

  declare createdAt: Date

  declare updatedAt: Date
}

export const pairedDeviceColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  name: { type: DataTypes.STRING(60), allowNull: false },
  secretHash: { type: DataTypes.STRING(64), allowNull: false },
  pairedBy: { type: DataTypes.STRING(36), allowNull: true },
  userAgent: { type: DataTypes.STRING(300), allowNull: true },
  lastSeenAt: { type: DataTypes.DATE, allowNull: true },
  lastIp: { type: DataTypes.STRING(64), allowNull: true },
  revokedAt: { type: DataTypes.DATE, allowNull: true },
  revokedBy: { type: DataTypes.STRING(36), allowNull: true },
  createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW }
}

/** Sessions opened from a paired device: revoking the device ends them. */
export class SequelizePairedDeviceSessionModel extends Model {
  declare id: string

  declare pairedDeviceId: string

  declare familyId: string | null

  declare temporarySessionId: string | null

  declare createdAt: Date
}

export const pairedDeviceSessionColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true },
  pairedDeviceId: { type: DataTypes.STRING(36), allowNull: false },
  familyId: { type: DataTypes.STRING(36), allowNull: true },
  temporarySessionId: { type: DataTypes.STRING(36), allowNull: true },
  createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW }
}

/** Per-store switch: network sign-ins require a paired device. Missing row = not required. */
export class SequelizeDevicePairingSettingsModel extends Model {
  declare idStore: string

  declare requirePairing: boolean

  declare updatedBy: string | null

  declare updatedAt: Date
}

export const devicePairingSettingsColumns = {
  idStore: { type: DataTypes.STRING(36), primaryKey: true },
  requirePairing: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  updatedBy: { type: DataTypes.STRING(36), allowNull: true },
  createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW }
}

const options = (modelName: string, tableName: string) => ({
  sequelize, modelName, tableName, freezeTableName: true, timestamps: true
})

SequelizeDevicePairingCodeModel.init(devicePairingCodeColumns, options('DevicePairingCode', DEVICE_PAIRING_CODE_TABLE))
SequelizePairedDeviceModel.init(pairedDeviceColumns, options('PairedDevice', PAIRED_DEVICE_TABLE))
SequelizePairedDeviceSessionModel.init(pairedDeviceSessionColumns, options('PairedDeviceSession', PAIRED_DEVICE_SESSION_TABLE))
SequelizeDevicePairingSettingsModel.init(devicePairingSettingsColumns, options('DevicePairingSettings', DEVICE_PAIRING_SETTINGS_TABLE))
