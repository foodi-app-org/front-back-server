import {
 DataTypes, Model, Optional, STRING, UUIDV4
} from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'
import { StoreFiscalSnapshot, StoreTaxProfileVersion } from '../../../../domain/entities/store-legal-profile.entity'

const sequelize = connect()

export const STORE_TAX_PROFILE_VERSION_MODEL = 'store_tax_profile_versions'

type VersionCreation = Optional<StoreTaxProfileVersion, 'stpvId' | 'createdAt' | 'supersededAt' | 'supersededBy'>

/** R4.04 (ONB-13/PRF-7/PRF-8): versiones append-only del perfil fiscal, con vigencia y actor. */
export class SequelizeStoreTaxProfileVersionModel
  extends Model<StoreTaxProfileVersion, VersionCreation>
  implements StoreTaxProfileVersion {
  declare stpvId: string

  declare idStore: string

  declare effectiveFrom: Date

  declare actorId: string

  declare reason: string

  declare snapshot: StoreFiscalSnapshot

  declare previousSnapshot: StoreFiscalSnapshot | null

  declare supersededAt: Date | null

  declare supersededBy: string | null

  declare createdAt: Date
}

export const columnsStoreTaxProfileVersion = {
  stpvId: { type: STRING(36), primaryKey: true, defaultValue: UUIDV4, allowNull: false },
  idStore: { type: STRING(36), allowNull: false },
  effectiveFrom: { type: DataTypes.DATE, allowNull: false },
  actorId: { type: STRING(100), allowNull: false },
  reason: { type: STRING(255), allowNull: false },
  snapshot: { type: DataTypes.JSON, allowNull: false },
  previousSnapshot: { type: DataTypes.JSON, allowNull: true },
  /** H5: programada que un cambio inmediato posterior (o una cancelación) dejó sin efecto. */
  supersededAt: { type: DataTypes.DATE, allowNull: true },
  /** Versión que la reemplazó; null con `supersededAt` = cancelada por el propietario. */
  supersededBy: { type: STRING(36), allowNull: true },
  createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW }
}

SequelizeStoreTaxProfileVersionModel.init(columnsStoreTaxProfileVersion, {
  sequelize,
  modelName: STORE_TAX_PROFILE_VERSION_MODEL,
  freezeTableName: true,
  timestamps: true,
  updatedAt: false
})
