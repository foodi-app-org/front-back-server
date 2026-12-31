import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { DataTypes, Model } from 'sequelize'

const sequelize = connect()

type Minor = string | number

/** Factura de proveedor: reconoce la deuda (2205) y el IVA; nunca mueve unidades (roadmap §44.3). */
export class SequelizeSupplierInvoiceModel extends Model {
  declare id: string

  declare idStore: string

  declare number: number

  declare thirdPartyId: string

  declare docKind: string

  declare docPrefix: string

  declare docNumber: string

  /** Unicidad del documento del proveedor mientras está vigente; al anular se libera. */
  declare docKey: string

  declare cufe: string | null

  declare issueDate: string

  declare dueDate: string

  declare accountingDate: string

  declare status: string

  declare subtotalMinor: Minor

  declare taxMinor: Minor

  declare deductibleMinor: Minor

  declare nonRecoverableMinor: Minor

  declare totalMinor: Minor

  declare paidMinor: Minor

  /** Perfiles congelados (comprador y proveedor) a la fecha de emisión. */
  declare taxSnapshot: string

  declare notes: string | null

  declare idempotencyKey: string

  declare requestHash: string

  declare createdBy: string

  declare createdAt: Date

  declare voidedBy: string | null

  declare voidedAt: Date | null

  declare voidReason: string | null
}

export const supplierInvoiceColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  number: { type: DataTypes.INTEGER, allowNull: false },
  thirdPartyId: { type: DataTypes.STRING(36), allowNull: false },
  docKind: { type: DataTypes.STRING(24), allowNull: false },
  docPrefix: { type: DataTypes.STRING(10), allowNull: false, defaultValue: '' },
  docNumber: { type: DataTypes.STRING(30), allowNull: false },
  docKey: { type: DataTypes.STRING(120), allowNull: false },
  cufe: { type: DataTypes.STRING(120), allowNull: true },
  issueDate: { type: DataTypes.STRING(10), allowNull: false },
  dueDate: { type: DataTypes.STRING(10), allowNull: false },
  accountingDate: { type: DataTypes.STRING(10), allowNull: false },
  status: { type: DataTypes.STRING(12), allowNull: false },
  subtotalMinor: { type: DataTypes.BIGINT, allowNull: false },
  taxMinor: { type: DataTypes.BIGINT, allowNull: false },
  deductibleMinor: { type: DataTypes.BIGINT, allowNull: false },
  nonRecoverableMinor: { type: DataTypes.BIGINT, allowNull: false },
  totalMinor: { type: DataTypes.BIGINT, allowNull: false },
  paidMinor: { type: DataTypes.BIGINT, allowNull: false, defaultValue: 0 },
  /** Σ notas crédito (F10): saldo = total − pagado − acreditado. */
  creditedMinor: { type: DataTypes.BIGINT, allowNull: false, defaultValue: 0 },
  taxSnapshot: { type: DataTypes.TEXT, allowNull: false },
  notes: { type: DataTypes.STRING(500), allowNull: true },
  idempotencyKey: { type: DataTypes.STRING(100), allowNull: false },
  requestHash: { type: DataTypes.STRING(64), allowNull: false },
  createdBy: { type: DataTypes.STRING(100), allowNull: false },
  createdAt: { type: DataTypes.DATE, allowNull: false },
  voidedBy: { type: DataTypes.STRING(100), allowNull: true },
  voidedAt: { type: DataTypes.DATE, allowNull: true },
  voidReason: { type: DataTypes.STRING(300), allowNull: true }
}

SequelizeSupplierInvoiceModel.init(supplierInvoiceColumns, {
  sequelize, modelName: 'supplier_invoices', tableName: 'supplier_invoices', freezeTableName: true, timestamps: true, updatedAt: false
})

export class SequelizeSupplierInvoiceLineModel extends Model {
  declare id: string

  declare idStore: string

  declare invoiceId: string

  declare lineNo: number

  declare receiptLineId: string

  declare unitType: string

  declare unitId: string

  declare qty: number

  declare unitPriceMinor: Minor

  declare baseMinor: Minor

  declare taxCode: string | null

  declare destination: string

  declare taxMinor: Minor

  declare deductibleMinor: Minor

  declare nonRecoverableMinor: Minor

  declare deductReason: string

  declare provisionalMinor: Minor

  declare deltaInStockMinor: Minor

  declare deltaSoldMinor: Minor

  declare layerVersion: number
}

export const supplierInvoiceLineColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  invoiceId: { type: DataTypes.STRING(36), allowNull: false },
  lineNo: { type: DataTypes.INTEGER, allowNull: false },
  receiptLineId: { type: DataTypes.STRING(36), allowNull: false },
  unitType: { type: DataTypes.STRING(10), allowNull: false },
  unitId: { type: DataTypes.STRING(36), allowNull: false },
  qty: { type: DataTypes.INTEGER, allowNull: false },
  unitPriceMinor: { type: DataTypes.BIGINT, allowNull: false },
  baseMinor: { type: DataTypes.BIGINT, allowNull: false },
  taxCode: { type: DataTypes.STRING(20), allowNull: true },
  destination: { type: DataTypes.STRING(10), allowNull: false },
  taxMinor: { type: DataTypes.BIGINT, allowNull: false },
  deductibleMinor: { type: DataTypes.BIGINT, allowNull: false },
  nonRecoverableMinor: { type: DataTypes.BIGINT, allowNull: false },
  deductReason: { type: DataTypes.STRING(30), allowNull: false },
  provisionalMinor: { type: DataTypes.BIGINT, allowNull: false },
  deltaInStockMinor: { type: DataTypes.BIGINT, allowNull: false },
  deltaSoldMinor: { type: DataTypes.BIGINT, allowNull: false },
  layerVersion: { type: DataTypes.INTEGER, allowNull: false },
  /** F10: unidades devueltas y base acreditada por notas crédito sobre esta línea. */
  qtyReturned: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  creditedBaseMinor: { type: DataTypes.BIGINT, allowNull: false, defaultValue: 0 }
}

SequelizeSupplierInvoiceLineModel.init(supplierInvoiceLineColumns, {
  sequelize, modelName: 'supplier_invoice_lines', tableName: 'supplier_invoice_lines', freezeTableName: true, timestamps: false
})
