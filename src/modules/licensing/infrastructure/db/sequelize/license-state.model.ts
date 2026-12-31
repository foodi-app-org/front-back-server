import { DataTypes, Model } from 'sequelize'

import connect from '../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

export const LICENSE_STATE_TABLE = 'license_states'

/**
 * Enrollment and last accepted permit of each store hosted by this server (public schema: one row per store).
 * The permit is the signed token; claims are re-verified on load, never trusted from columns.
 */
export class SequelizeLicenseStateModel extends Model {
  declare idStore: string

  declare installationId: string | null

  /** Store id in billing. */
  declare billingStoreId: string | null

  declare ownerEmail: string | null

  declare permit: string | null

  declare permitSeq: number | null

  declare permitIat: number | null

  /** Greatest trusted instant (ms) seen: a rewound local clock cannot extend the license. */
  declare maxTrustedTimeMs: number | string

  declare lastRefreshAt: Date | null

  declare lastError: string | null

  declare createdAt: Date

  declare updatedAt: Date
}

export const LICENSE_STATE_ATTRIBUTES = [
  'idStore', 'installationId', 'billingStoreId', 'ownerEmail', 'permit', 'permitSeq', 'permitIat', 'maxTrustedTimeMs', 'lastRefreshAt', 'lastError'
]

export const licenseStateColumns = {
  idStore: { type: DataTypes.STRING(36), primaryKey: true },
  installationId: { type: DataTypes.STRING(36), allowNull: true },
  billingStoreId: { type: DataTypes.STRING(64), allowNull: true },
  ownerEmail: { type: DataTypes.STRING(200), allowNull: true },
  permit: { type: DataTypes.TEXT, allowNull: true },
  permitSeq: { type: DataTypes.INTEGER, allowNull: true },
  permitIat: { type: DataTypes.INTEGER, allowNull: true },
  maxTrustedTimeMs: { type: DataTypes.BIGINT, allowNull: false, defaultValue: 0 },
  lastRefreshAt: { type: DataTypes.DATE, allowNull: true },
  lastError: { type: DataTypes.STRING(300), allowNull: true },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizeLicenseStateModel.init(licenseStateColumns, {
  sequelize,
  modelName: 'LicenseState',
  tableName: LICENSE_STATE_TABLE,
  freezeTableName: true,
  timestamps: true
})
