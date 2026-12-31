import { DataTypes, Model } from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

/** TAX-2.3: desglose fiscal por tarifa de una venta (taxSummary del motor), inmutable. */
export const SALE_TAX_LINE_MODEL = 'sale_tax_lines'

export interface ISaleTaxLineAttributes {
  id?: string
  idStore: string
  /** FK lógica a orders_statuses.stPId (la clave de la venta). */
  saleId: string
  pCodeRef: string
  taxCode: string
  taxKind: string
  rate: number | string
  base: number | string
  tax: number | string
  lineCount: number
  /** R5.04: actividad de la tarifa si todas sus líneas comparten una; null = mixta o sin actividad. */
  eaId?: string | null
  /** R9.06 (DAT-5): familia y tributo DIAN del catálogo al vender; null = venta anterior (fallback al catálogo). */
  family?: string | null
  dianCode?: string | null
  createdAt?: Date
}

export class SequelizeSaleTaxLineModel extends Model<ISaleTaxLineAttributes> {
  declare id: string

  declare idStore: string

  declare saleId: string

  declare pCodeRef: string

  declare taxCode: string

  declare taxKind: string

  declare rate: number | string

  declare base: number | string

  declare tax: number | string

  declare lineCount: number

  declare eaId: string | null

  declare family: string | null

  declare dianCode: string | null

  declare createdAt: Date
}

export const columnsSaleTaxLine = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false, defaultValue: DataTypes.UUIDV4 },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  saleId: { type: DataTypes.STRING(36), allowNull: false },
  pCodeRef: { type: DataTypes.STRING(100), allowNull: false },
  taxCode: { type: DataTypes.STRING(20), allowNull: false },
  taxKind: { type: DataTypes.STRING(10), allowNull: false },
  rate: { type: DataTypes.DECIMAL(7, 4), allowNull: false },
  base: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
  tax: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
  lineCount: { type: DataTypes.INTEGER, allowNull: false },
  eaId: { type: DataTypes.STRING(36), allowNull: true },
  family: { type: DataTypes.STRING(10), allowNull: true },
  dianCode: { type: DataTypes.STRING(4), allowNull: true },
  createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW }
}

/**
 * R9.05 (DAT-12): índices de sale_tax_lines, fuente única para `Model.init` (sync en tests/SQLite) y la
 * migración 20261130140000 (que les pone nombre por schema). UNIQUE: un reintento nunca duplica el desglose.
 */
export const SALE_TAX_LINE_INDEXES = {
  sale: { fields: ['saleId', 'taxCode', 'taxKind', 'rate'], unique: true },
  storeDate: { fields: ['idStore', 'createdAt'], unique: false }
} as const

SequelizeSaleTaxLineModel.init(columnsSaleTaxLine, {
  sequelize,
  modelName: SALE_TAX_LINE_MODEL,
  freezeTableName: true,
  timestamps: false,
  indexes: Object.values(SALE_TAX_LINE_INDEXES).map(({ fields, unique }) => ({ fields: [...fields], unique }))
})

export default SequelizeSaleTaxLineModel
