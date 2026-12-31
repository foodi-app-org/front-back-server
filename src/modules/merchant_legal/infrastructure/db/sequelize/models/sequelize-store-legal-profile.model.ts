import {
 BOOLEAN, DataTypes, Model, Optional, STRING, UUIDV4
} from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'
import {
  DocumentType,
  PersonType,
  StoreEconomicActivity,
  StoreLegalProfile,
  TaxRegime
} from '../../../../domain/entities/store-legal-profile.entity'

const sequelize = connect()

export const STORE_LEGAL_PROFILE_MODEL = 'store_legal_profiles'
export const STORE_ECONOMIC_ACTIVITY_MODEL = 'store_economic_activities'

type ProfileCreation = Optional<StoreLegalProfile, 'slpId' | 'createdAt' | 'updatedAt'>

export class SequelizeStoreLegalProfileModel
  extends Model<StoreLegalProfile, ProfileCreation>
  implements StoreLegalProfile {
  declare slpId: string

  declare idStore: string

  declare personType: PersonType

  declare documentType: DocumentType

  declare documentNumber: string

  declare verificationDigit: string | null

  declare businessName: string

  declare legalRepresentative: string | null

  declare legalRepresentativeDocument: string | null

  declare taxRegime: TaxRegime

  declare isFranchise: boolean

  declare incResponsible: boolean | null

  declare vatResponsible: boolean | null

  declare exemptProducer: boolean | null

  declare tradeName: string | null

  declare termsVersion: string

  declare acceptedTermsAt: Date

  declare acceptedPrivacyAt: Date

  declare acceptedFundsOriginAt: Date

  declare createdAt: Date

  declare updatedAt: Date
}

export const columnsStoreLegalProfile = {
  slpId: { type: STRING(36), primaryKey: true, defaultValue: UUIDV4, allowNull: false },
  idStore: { type: STRING(36), allowNull: false, unique: true },
  personType: { type: STRING(20), allowNull: false },
  documentType: { type: STRING(10), allowNull: false },
  documentNumber: { type: STRING(20), allowNull: false },
  verificationDigit: { type: STRING(1), allowNull: true },
  businessName: { type: STRING(150), allowNull: false },
  legalRepresentative: { type: STRING(150), allowNull: true },
  legalRepresentativeDocument: { type: STRING(20), allowNull: true },
  taxRegime: { type: STRING(30), allowNull: false },
  isFranchise: { type: BOOLEAN, allowNull: false, defaultValue: false },
  // D-11 (RT-03-01): responsable de INC; null = sin declarar (migración public 20261201141000).
  incResponsible: { type: BOOLEAN, allowNull: true },
  // C1: responsable de IVA; null = sin declarar (migración public 20261205100000).
  vatResponsible: { type: BOOLEAN, allowNull: true },
  // C3: productor de bienes exentos; null = sin declarar (migración public 20261205110000).
  exemptProducer: { type: BOOLEAN, allowNull: true },
  tradeName: { type: STRING(150), allowNull: true },
  termsVersion: { type: STRING(20), allowNull: false },
  acceptedTermsAt: { type: DataTypes.DATE, allowNull: false },
  acceptedPrivacyAt: { type: DataTypes.DATE, allowNull: false },
  acceptedFundsOriginAt: { type: DataTypes.DATE, allowNull: false },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizeStoreLegalProfileModel.init(columnsStoreLegalProfile, {
  sequelize,
  modelName: STORE_LEGAL_PROFILE_MODEL,
  freezeTableName: true,
  timestamps: true
})

type ActivityCreation = Optional<StoreEconomicActivity, 'seaId' | 'createdAt'>

export class SequelizeStoreEconomicActivityModel
  extends Model<StoreEconomicActivity, ActivityCreation>
  implements StoreEconomicActivity {
  declare seaId: string

  declare idStore: string

  declare eaId: string

  declare isPrimary: boolean

  declare createdAt: Date
}

export const columnsStoreEconomicActivity = {
  seaId: { type: STRING(36), primaryKey: true, defaultValue: UUIDV4, allowNull: false },
  idStore: { type: STRING(36), allowNull: false },
  eaId: { type: STRING(36), allowNull: false },
  isPrimary: { type: BOOLEAN, allowNull: false, defaultValue: false },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizeStoreEconomicActivityModel.init(columnsStoreEconomicActivity, {
  sequelize,
  modelName: STORE_ECONOMIC_ACTIVITY_MODEL,
  freezeTableName: true,
  timestamps: false
})
