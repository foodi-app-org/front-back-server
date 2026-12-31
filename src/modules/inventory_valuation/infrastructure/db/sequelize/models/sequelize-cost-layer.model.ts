import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { DataTypes, Model } from 'sequelize'

const sequelize = connect()

/** Una fila por unidad de inventario: cantidad y valor total (promedio ponderado). Esquema por tenant. */
export class SequelizeCostLayerModel extends Model {
  declare idStore: string

  declare unitType: string

  declare unitId: string

  declare qtyOnHand: number

  /** null = unidades sin costo conocido (requiere apertura valorada). */
  declare valueMinor: string | number | null

  /** VALUED | PROVISIONAL: el valor incluye recepciones sin factura (costo provisional). */
  declare costSource: string

  declare version: number

  declare updatedAt: Date
}

export const costLayerColumns = {
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  unitType: { type: DataTypes.STRING(10), primaryKey: true, allowNull: false },
  unitId: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  qtyOnHand: { type: DataTypes.INTEGER, allowNull: false },
  valueMinor: { type: DataTypes.BIGINT, allowNull: true },
  costSource: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'VALUED' },
  version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  updatedAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizeCostLayerModel.init(costLayerColumns, {
  sequelize, modelName: 'inventory_cost_layers', tableName: 'inventory_cost_layers', freezeTableName: true, timestamps: false
})

/**
 * Costo congelado de cada salida por venta y de cada reintegro por devolución o cancelación (F11). `costMinor` null =
 * unidades sin costo conocido (sin apertura valorada): nunca se inventa costo.
 */
export class SequelizeSaleCostLineModel extends Model {}

export const saleCostLineColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  saleRef: { type: DataTypes.STRING(100), allowNull: false },
  saleId: { type: DataTypes.STRING(36), allowNull: true },
  /** SALE | RETURN (devolución o cancelación). */
  kind: { type: DataTypes.STRING(8), allowNull: false },
  docRef: { type: DataTypes.STRING(100), allowNull: true },
  unitType: { type: DataTypes.STRING(10), allowNull: false },
  unitId: { type: DataTypes.STRING(36), allowNull: false },
  qty: { type: DataTypes.INTEGER, allowNull: false },
  costMinor: { type: DataTypes.BIGINT, allowNull: true },
  costSource: { type: DataTypes.STRING(12), allowNull: false },
  /** F13: plato vendido al que se atribuye el costo del insumo (receta); null = la propia unidad. */
  sourceUnitId: { type: DataTypes.STRING(36), allowNull: true },
  createdAt: { type: DataTypes.DATE, allowNull: false }
}

SequelizeSaleCostLineModel.init(saleCostLineColumns, {
  sequelize, modelName: 'sale_cost_lines', tableName: 'sale_cost_lines', freezeTableName: true, timestamps: true, updatedAt: false
})
