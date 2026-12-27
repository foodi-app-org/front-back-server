// models/productOptionalExtraSold.model.ts

import { DataTypes, STRING } from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'
import {
  // ASSOCIATION_PRODUCTS_NAME,
  columnsProduct,
  SequelizeProductModel
} from './sequelize-product.model'
// import { SequelizeProductExtraSold } from '@modules/product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra-sold.model'

const sequelize = connect()

export const PRODUCT_MODEL_SOLD = 'product_models_sold'

/**
 * Sequelize model definition for sold optional sub extras
 */
export class SequelizeProductSold extends SequelizeProductModel {
  declare pCodeRef: string
}

// `supplyType` y `measureUnit` son del catálogo: la línea vendida no los guarda.
const { supplyType: _supplyType, measureUnit: _measureUnit, ...inheritedColumns } = columnsProduct

export const columnsProductSold = {
  ...inheritedColumns,
  optionalProductId: {
    type: STRING(36),
    primaryKey: false,
    autoIncrement: false,
    defaultValue: DataTypes.UUIDV4,
    allowNull: false,
    comment: 'Reference to the original optional extra product ID'
  },
  pCodeRef: {
    type: STRING(100),
    unique: false,
    allowNull: false
  },
  // TAX-2.3 snapshot fiscal de la línea (migración status_order 20261130140000). `taxCode`
  // (heredado de columnsProduct) guarda aquí el código EFECTIVO resuelto al vender.
  // taxBase/taxAmount: de la línea completa (producto + extras, tras descuentos).
  taxRate: { type: DataTypes.DECIMAL(7, 4), allowNull: true },
  taxIncluded: { type: DataTypes.BOOLEAN, allowNull: true },
  taxBase: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
  taxAmount: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
  taxKind: { type: STRING(10), allowNull: true },
  taxAmountPerUnit: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
  // R5.04: unidad de negocio (eaId de la categoría) congelada al vender; null = "Sin actividad".
  eaId: { type: STRING(36), allowNull: true },
  // R9.06 (DAT-5): familia y tributo DIAN del catálogo al vender (migración status_order 20261201165000).
  taxFamily: { type: STRING(10), allowNull: true },
  taxDianCode: { type: STRING(4), allowNull: true },
  // D-13 (RT-03-04): origen del código (PRODUCT|CATEGORY|ACTIVITY|STORE|UNCLASSIFIED); migración status_order 20261201166000.
  taxSource: { type: STRING(12), allowNull: true },
  discount: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
    defaultValue: 0.0,
    comment: 'Discount applied to the sold product',
    validate: {
      min: 0,
      max: 100
    }
  }
}
/**
 * Init model with same columns but different table
 */
SequelizeProductSold.init(columnsProductSold, {
  sequelize,
  modelName: PRODUCT_MODEL_SOLD,
  freezeTableName: true,
  timestamps: false
})


// SequelizeProductSold.hasMany(SequelizeProductExtraSold, {
//   as: 'dataExtra',
//   foreignKey: 'pId',
//   sourceKey: 'pId'
// })

// SequelizeProductExtraSold.belongsTo(SequelizeProductSold, {
//   as: ASSOCIATION_PRODUCTS_NAME,
//   foreignKey: 'pId',
//   targetKey: 'pId'
// })


