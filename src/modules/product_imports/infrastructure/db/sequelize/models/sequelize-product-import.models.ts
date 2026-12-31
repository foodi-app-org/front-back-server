import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { DataTypes, Model } from 'sequelize'

const sequelize = connect()

export const PRODUCT_IMPORT_JOBS = 'product_import_jobs'
export const PRODUCT_IMPORT_ROWS = 'product_import_rows'

/** Trabajo de importación: el borrador y, tras confirmarse, el registro de lo procesado. Los JSON van como texto. */
export class SequelizeProductImportJobModel extends Model {
  declare id: string

  declare idStore: string

  declare status: string

  declare fileName: string

  declare idempotencyKey: string

  declare totalRows: number

  declare processedRows: number

  declare failedRows: number

  declare moneyConvention: string | null

  declare summary: string | null

  declare documents: string

  declare report: string | null

  declare error: string | null

  declare createdBy: string

  declare createdByName: string | null

  declare validatedAt: Date | null

  declare context: string | null

  declare startedAt: Date | null

  declare confirmedAt: Date | null

  declare finishedAt: Date | null

  declare createdAt: Date

  declare updatedAt: Date
}

export const productImportJobColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  status: { type: DataTypes.STRING(24), allowNull: false, defaultValue: 'PENDING' },
  fileName: { type: DataTypes.STRING(255), allowNull: false },
  idempotencyKey: { type: DataTypes.STRING(80), allowNull: false },
  totalRows: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  processedRows: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  failedRows: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  // Separador decimal detectado en el archivo ('.', ',', 'MIXED'); null = sin señal.
  moneyConvention: { type: DataTypes.STRING(6), allowNull: true },
  summary: { type: DataTypes.TEXT, allowNull: true },
  documents: { type: DataTypes.TEXT, allowNull: false, defaultValue: '[]' },
  report: { type: DataTypes.TEXT, allowNull: true },
  error: { type: DataTypes.TEXT, allowNull: true },
  createdBy: { type: DataTypes.STRING(36), allowNull: false },
  createdByName: { type: DataTypes.STRING(150), allowNull: true },
  validatedAt: { type: DataTypes.DATE, allowNull: true },
  // Quién confirmó y con qué capacidades procesa el trabajo (JSON).
  context: { type: DataTypes.TEXT, allowNull: true },
  startedAt: { type: DataTypes.DATE, allowNull: true },
  confirmedAt: { type: DataTypes.DATE, allowNull: true },
  finishedAt: { type: DataTypes.DATE, allowNull: true },
  createdAt: { type: DataTypes.DATE, allowNull: false },
  updatedAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizeProductImportJobModel.init(productImportJobColumns, {
  sequelize, modelName: PRODUCT_IMPORT_JOBS, tableName: PRODUCT_IMPORT_JOBS, freezeTableName: true, timestamps: true
})

/**
 * Fila del archivo: celdas crudas (`raw`), valores interpretados, decisiones del usuario (`decisions`) y el
 * resultado de la última validación. `operationKey` es la clave de idempotencia de las escrituras de la fila.
 */
export class SequelizeProductImportRowModel extends Model {
  declare id: string

  declare jobId: string

  declare idStore: string

  declare rowNumber: number

  declare operationKey: string

  declare raw: string

  declare name: string | null

  declare nameKey: string | null

  declare barcode: string | null

  declare sku: string | null

  declare category: string | null

  declare categoryKey: string | null

  declare salePrice: string | null

  declare unitCost: string | null

  declare quantity: number | null

  declare supplier: string | null

  declare supplierKey: string | null

  declare supplierSku: string | null

  declare purchaseTaxCode: string | null

  declare costIncludesTax: boolean | null

  declare taxCode: string | null

  declare decisions: string

  declare kind: string

  declare state: string

  declare action: string

  declare stockMode: string

  declare quantityMode: string

  declare updateFields: string

  declare matchProductId: string | null

  declare categoryId: string | null

  declare createCategory: boolean

  declare supplierId: string | null

  declare linkSupplier: boolean

  declare documentKey: string | null

  declare adjustReason: string | null

  declare currentStock: number | null

  declare resultingStock: number | null

  declare unitsIn: number

  declare issues: string

  declare errorCount: number

  declare warningCount: number

  declare matches: string

  declare profit: string | null

  declare profitStatus: string | null

  declare unresolvedCategory: string | null

  declare unresolvedSupplier: string | null

  declare validatedHash: string | null

  declare productId: string | null

  declare result: string | null

  declare error: string | null

  declare attempts: number

  declare processedAt: Date | null

  declare createdAt: Date

  declare updatedAt: Date
}

export const productImportRowColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  jobId: { type: DataTypes.STRING(36), allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  rowNumber: { type: DataTypes.INTEGER, allowNull: false },
  operationKey: { type: DataTypes.STRING(64), allowNull: false },
  raw: { type: DataTypes.TEXT, allowNull: false },
  name: { type: DataTypes.STRING(255), allowNull: true },
  nameKey: { type: DataTypes.STRING(255), allowNull: true },
  // Código de barras como TEXTO: conserva ceros iniciales.
  barcode: { type: DataTypes.STRING(50), allowNull: true },
  sku: { type: DataTypes.STRING(100), allowNull: true },
  category: { type: DataTypes.STRING(300), allowNull: true },
  categoryKey: { type: DataTypes.STRING(300), allowNull: true },
  // Montos como decimal canónico en texto; el cálculo es en centavos bigint.
  salePrice: { type: DataTypes.STRING(20), allowNull: true },
  unitCost: { type: DataTypes.STRING(20), allowNull: true },
  quantity: { type: DataTypes.INTEGER, allowNull: true },
  supplier: { type: DataTypes.STRING(300), allowNull: true },
  supplierKey: { type: DataTypes.STRING(300), allowNull: true },
  supplierSku: { type: DataTypes.STRING(60), allowNull: true },
  taxCode: { type: DataTypes.STRING(20), allowNull: true },
  // D-01: impuesto de la línea de compra y si el costo del archivo lo incluye (null = no declarado).
  purchaseTaxCode: { type: DataTypes.STRING(20), allowNull: true },
  costIncludesTax: { type: DataTypes.BOOLEAN, allowNull: true },
  decisions: { type: DataTypes.TEXT, allowNull: false, defaultValue: '{}' },
  kind: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'NEW' },
  state: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'NEEDS_DECISION' },
  action: { type: DataTypes.STRING(8), allowNull: false, defaultValue: 'SKIP' },
  stockMode: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'NONE' },
  quantityMode: { type: DataTypes.STRING(4), allowNull: false, defaultValue: 'ADD' },
  updateFields: { type: DataTypes.TEXT, allowNull: false, defaultValue: '[]' },
  matchProductId: { type: DataTypes.STRING(36), allowNull: true },
  categoryId: { type: DataTypes.STRING(36), allowNull: true },
  createCategory: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  supplierId: { type: DataTypes.STRING(36), allowNull: true },
  linkSupplier: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  documentKey: { type: DataTypes.STRING(120), allowNull: true },
  adjustReason: { type: DataTypes.STRING(500), allowNull: true },
  currentStock: { type: DataTypes.INTEGER, allowNull: true },
  resultingStock: { type: DataTypes.INTEGER, allowNull: true },
  unitsIn: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  issues: { type: DataTypes.TEXT, allowNull: false, defaultValue: '[]' },
  errorCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  warningCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  matches: { type: DataTypes.TEXT, allowNull: false, defaultValue: '[]' },
  profit: { type: DataTypes.TEXT, allowNull: true },
  profitStatus: { type: DataTypes.STRING(14), allowNull: true },
  unresolvedCategory: { type: DataTypes.STRING(300), allowNull: true },
  unresolvedSupplier: { type: DataTypes.STRING(300), allowNull: true },
  // Huella de lo validado (datos + decisiones): al confirmar se procesa exactamente lo que se revisó.
  validatedHash: { type: DataTypes.STRING(64), allowNull: true },
  productId: { type: DataTypes.STRING(36), allowNull: true },
  // Lo que la fila produjo al procesarse (JSON): producto creado, vínculo, unidades, valor, kardex y asientos.
  result: { type: DataTypes.TEXT, allowNull: true },
  error: { type: DataTypes.TEXT, allowNull: true },
  attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  processedAt: { type: DataTypes.DATE, allowNull: true },
  createdAt: { type: DataTypes.DATE, allowNull: false },
  updatedAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizeProductImportRowModel.init(productImportRowColumns, {
  sequelize, modelName: PRODUCT_IMPORT_ROWS, tableName: PRODUCT_IMPORT_ROWS, freezeTableName: true, timestamps: true
})
