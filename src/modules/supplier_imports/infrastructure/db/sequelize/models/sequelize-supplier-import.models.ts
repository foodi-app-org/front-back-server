import { DataTypes, Model } from 'sequelize'

import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

export const SUPPLIER_IMPORT_JOBS = 'supplier_import_jobs'
export const SUPPLIER_IMPORT_ROWS = 'supplier_import_rows'

/** Trabajo de importación de proveedores: el borrador y, tras confirmarse, el registro de lo procesado. Los JSON van como texto. */
export class SequelizeSupplierImportJobModel extends Model {}

export const supplierImportJobColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  status: { type: DataTypes.STRING(24), allowNull: false, defaultValue: 'PENDING' },
  fileName: { type: DataTypes.STRING(255), allowNull: false },
  idempotencyKey: { type: DataTypes.STRING(80), allowNull: false },
  totalRows: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  processedRows: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  failedRows: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  summary: { type: DataTypes.TEXT, allowNull: true },
  report: { type: DataTypes.TEXT, allowNull: true },
  error: { type: DataTypes.TEXT, allowNull: true },
  createdBy: { type: DataTypes.STRING(100), allowNull: false },
  createdByName: { type: DataTypes.STRING(150), allowNull: true },
  // Quién confirmó y con qué capacidades se procesa (JSON).
  context: { type: DataTypes.TEXT, allowNull: true },
  startedAt: { type: DataTypes.DATE, allowNull: true },
  confirmedAt: { type: DataTypes.DATE, allowNull: true },
  finishedAt: { type: DataTypes.DATE, allowNull: true },
  createdAt: { type: DataTypes.DATE, allowNull: false },
  updatedAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizeSupplierImportJobModel.init(supplierImportJobColumns, {
  sequelize, modelName: SUPPLIER_IMPORT_JOBS, tableName: SUPPLIER_IMPORT_JOBS, freezeTableName: true, timestamps: true
})

/** Fila del archivo: celdas crudas, decisiones y la última evaluación (JSON), con las columnas por las que se filtra. */
export class SequelizeSupplierImportRowModel extends Model {}

export const supplierImportRowColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  jobId: { type: DataTypes.STRING(36), allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  rowNumber: { type: DataTypes.INTEGER, allowNull: false },
  operationKey: { type: DataTypes.STRING(64), allowNull: false },
  raw: { type: DataTypes.TEXT, allowNull: false },
  decisions: { type: DataTypes.TEXT, allowNull: false, defaultValue: '{}' },
  evaluation: { type: DataTypes.TEXT, allowNull: true },
  // Documento normalizado (TIPO:NÚMERO): detecta repetidos dentro del archivo. El número crudo puede ser más largo que uno válido.
  documentKey: { type: DataTypes.STRING(620), allowNull: true },
  searchKey: { type: DataTypes.TEXT, allowNull: false, defaultValue: '' },
  kind: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'NEW' },
  state: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'NEEDS_DECISION' },
  action: { type: DataTypes.STRING(8), allowNull: false, defaultValue: 'SKIP' },
  errorCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  warningCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  municipalityPending: { type: DataTypes.TEXT, allowNull: true },
  municipalityKey: { type: DataTypes.TEXT, allowNull: true },
  vatPending: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  thirdPartyId: { type: DataTypes.STRING(36), allowNull: true },
  // Lo que la fila produjo al procesarse (JSON).
  result: { type: DataTypes.TEXT, allowNull: true },
  error: { type: DataTypes.TEXT, allowNull: true },
  processedAt: { type: DataTypes.DATE, allowNull: true },
  createdAt: { type: DataTypes.DATE, allowNull: false },
  updatedAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizeSupplierImportRowModel.init(supplierImportRowColumns, {
  sequelize, modelName: SUPPLIER_IMPORT_ROWS, tableName: SUPPLIER_IMPORT_ROWS, freezeTableName: true, timestamps: true
})
