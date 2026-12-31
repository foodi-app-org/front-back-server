import {
  INTEGER,
  Model,
  Optional,
  STRING,
  TEXT,
  UUIDV4
} from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

export const CATEGORY_PRODUCT_MODEL = 'category_products'

/**
 * Interface for store attributes
 */
export interface ICategoryProduct {
  carProId?: string
  idStore: string
  id?: string
  pName: string
  ProDescription?: string
  /** File name of the category image inside PATH_EXTERNAL_OS (null = no image). */
  ProImage?: string | null
  /** R5.01: impuesto por defecto de la categoría (null = hereda actividad → tienda). */
  taxCode?: string | null
  /** R5.02: unidad de negocio (actividad económica CIIU de la tienda); null = sin actividad propia. */
  eaId?: string | null
  pState?: number
  createdAt?: Date
  updatedAt?: Date
}

/**
 * Fields allowed during Store creation
 */
export type IStoreCreationAttributes = Optional<ICategoryProduct, 'idStore'>

/**
 * Sequelize Store Model
 */
export class SequelizeCategoryProductModel extends Model<ICategoryProduct, IStoreCreationAttributes> implements ICategoryProduct {
  public carProId!: string

  public idStore!: string

  public id?: string

  public pName!: string

  public ProDescription?: string

  public ProImage?: string | null

  public taxCode?: string | null

  public eaId?: string | null

  public pState?: number

  public createdAt?: Date

  public updatedAt?: Date
}

export const CategoryProductColumns = {
  carProId: {
    type: STRING(36),
    primaryKey: true,
    autoIncrement: false,
    defaultValue: UUIDV4,
    allowNull: false
  },
  // id store
  idStore: {
    type: STRING(36),
    allowNull: false
    // onUpdate: 'CASCADE',
    // onDelete: 'CASCADE',
    // references: {
    //   model: Store,
    //   key: 'idStore'
    // }
  },
  // User
  id: {
    type: STRING(36),
    allowNull: true
    // onUpdate: 'CASCADE',
    // onDelete: 'CASCADE',
    // references: {
    //   model: Users,
    //   key: 'id'
    // }
  },
  pName: {
    type: STRING,
    allowNull: true
  },
  ProDescription: {
    type: TEXT,
    allowNull: true
  },
  ProImage: {
    type: STRING,
    allowNull: true
  },
  // R5.01/R5.02: migración 20261201130000-add-tax-fields-to-category-products.
  taxCode: {
    type: STRING(20),
    allowNull: true
  },
  eaId: {
    type: STRING(36),
    allowNull: true
  },
  pState: {
    type: INTEGER,
    allowNull: true
  },
  createdAt: {
    type: 'TIMESTAMP',
    defaultValue: new Date(),
    allowNull: true
  },
  updatedAt: {
    type: 'TIMESTAMP',
    defaultValue: new Date(),
    allowNull: true
  }
}
/**
 * Sequelize toma el valor por defecto como hora de cada escritura: el fijo de `CategoryProductColumns`
 * (que también usa la migración inicial) dejaba en todas las ediciones la hora de arranque del servidor.
 */
const now = () => new Date()

SequelizeCategoryProductModel.init(
  {
    ...CategoryProductColumns,
    createdAt: { ...CategoryProductColumns.createdAt, defaultValue: now },
    updatedAt: { ...CategoryProductColumns.updatedAt, defaultValue: now }
  },
  {
    sequelize,
    modelName: CATEGORY_PRODUCT_MODEL,
    freezeTableName: true,
    timestamps: true,
    updatedAt: 'updatedAt',
    createdAt: 'createdAt'
  }
)

export default SequelizeCategoryProductModel
