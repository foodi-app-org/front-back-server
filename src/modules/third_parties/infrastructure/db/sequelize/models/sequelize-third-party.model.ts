import { foldedNameColumn } from '@shared/infrastructure/db/sequelize/name-search'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { col, DataTypes, fn, Model } from 'sequelize'

const sequelize = connect()

export const THIRD_PARTY_MODEL = 'third_parties'
export const THIRD_PARTY_TAX_PROFILE_MODEL = 'third_party_tax_profiles'

export const displayNameOrder = () => foldedNameColumn(fn('coalesce', col('tradeName'), col('name')))

/** Tercero del comercio (proveedor y/o cliente). Esquema por tenant: usar siempre `.schema(tenant)`. */
export class SequelizeThirdPartyModel extends Model {
  declare id: string

  declare idStore: string

  declare kind: string

  declare docType: string

  declare docNumber: string

  declare dv: string | null

  declare name: string

  declare tradeName: string | null

  declare email: string | null

  declare phone: string | null

  declare address: string | null

  declare municipalityCode: string | null

  declare contactName: string | null

  declare paymentTermDays: number

  declare isSupplier: boolean

  declare isCustomer: boolean

  declare notes: string | null

  declare status: string

  declare createdBy: string

  declare updatedBy: string

  declare createdAt: Date

  declare updatedAt: Date
}

export const thirdPartyColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  kind: { type: DataTypes.STRING(10), allowNull: false },
  docType: { type: DataTypes.STRING(10), allowNull: false },
  docNumber: { type: DataTypes.STRING(20), allowNull: false },
  dv: { type: DataTypes.STRING(1), allowNull: true },
  name: { type: DataTypes.STRING(200), allowNull: false },
  tradeName: { type: DataTypes.STRING(200), allowNull: true },
  email: { type: DataTypes.STRING(160), allowNull: true },
  phone: { type: DataTypes.STRING(30), allowNull: true },
  address: { type: DataTypes.STRING(200), allowNull: true },
  municipalityCode: { type: DataTypes.STRING(5), allowNull: true },
  contactName: { type: DataTypes.STRING(120), allowNull: true },
  paymentTermDays: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  isSupplier: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  isCustomer: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  notes: { type: DataTypes.STRING(500), allowNull: true },
  status: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'ACTIVE' },
  createdBy: { type: DataTypes.STRING(100), allowNull: false },
  updatedBy: { type: DataTypes.STRING(100), allowNull: false },
  createdAt: { type: DataTypes.DATE, allowNull: false },
  updatedAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizeThirdPartyModel.init(thirdPartyColumns, {
  sequelize, modelName: THIRD_PARTY_MODEL, tableName: THIRD_PARTY_MODEL, freezeTableName: true, timestamps: true
})

/** Responsabilidades tributarias con vigencia [validFrom, validTo). Append-only salvo el cierre de `validTo`. */
export class SequelizeThirdPartyTaxProfileModel extends Model {
  declare id: string

  declare idStore: string

  declare thirdPartyId: string

  declare vatResponsible: boolean

  declare incResponsible: boolean

  declare largeTaxpayer: boolean

  declare selfWithholder: boolean

  declare simpleRegime: boolean

  declare invoicingObligation: boolean

  declare validFrom: string

  declare validTo: string | null

  declare actorId: string

  declare reason: string

  declare createdAt: Date
}

export const thirdPartyTaxProfileColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  thirdPartyId: { type: DataTypes.STRING(36), allowNull: false },
  vatResponsible: { type: DataTypes.BOOLEAN, allowNull: false },
  incResponsible: { type: DataTypes.BOOLEAN, allowNull: false },
  largeTaxpayer: { type: DataTypes.BOOLEAN, allowNull: false },
  selfWithholder: { type: DataTypes.BOOLEAN, allowNull: false },
  simpleRegime: { type: DataTypes.BOOLEAN, allowNull: false },
  invoicingObligation: { type: DataTypes.BOOLEAN, allowNull: false },
  validFrom: { type: DataTypes.STRING(10), allowNull: false },
  validTo: { type: DataTypes.STRING(10), allowNull: true },
  actorId: { type: DataTypes.STRING(100), allowNull: false },
  reason: { type: DataTypes.STRING(300), allowNull: false },
  createdAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizeThirdPartyTaxProfileModel.init(thirdPartyTaxProfileColumns, {
  sequelize, modelName: THIRD_PARTY_TAX_PROFILE_MODEL, tableName: THIRD_PARTY_TAX_PROFILE_MODEL, freezeTableName: true, timestamps: true, updatedAt: false
})

// Cada consulta aplica el esquema del comercio a ambos modelos, sin FK hacia public.
SequelizeThirdPartyModel.hasMany(SequelizeThirdPartyTaxProfileModel, {
  as: 'taxProfiles', foreignKey: 'thirdPartyId', constraints: false
})
