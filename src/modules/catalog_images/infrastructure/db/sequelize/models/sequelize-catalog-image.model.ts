import {
 BOOLEAN, DATE, INTEGER, Model, NOW, Optional, STRING, UUIDV4
} from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

export const CATALOG_IMAGE_MODEL = 'catalog_images'

export interface ICatalogImage {
  imageId: string
  idStore: string
  entityType: string
  entityId: string
  fileName: string
  position: number
  isCover: boolean
  createdAt?: Date
  updatedAt?: Date
}

export type ICatalogImageCreation = Optional<ICatalogImage, 'imageId' | 'position' | 'isCover' | 'createdAt' | 'updatedAt'>

export class SequelizeCatalogImageModel extends Model<ICatalogImage, ICatalogImageCreation> implements ICatalogImage {
  declare imageId: string

  declare idStore: string

  declare entityType: string

  declare entityId: string

  declare fileName: string

  declare position: number

  declare isCover: boolean

  declare createdAt?: Date

  declare updatedAt?: Date
}

export const catalogImageColumns = {
  imageId: { type: STRING(36), primaryKey: true, defaultValue: UUIDV4, allowNull: false },
  idStore: { type: STRING(36), allowNull: false },
  entityType: { type: STRING(16), allowNull: false },
  entityId: { type: STRING(36), allowNull: false },
  fileName: { type: STRING, allowNull: false },
  position: { type: INTEGER, allowNull: false, defaultValue: 0 },
  isCover: { type: BOOLEAN, allowNull: false, defaultValue: false },
  createdAt: { type: DATE, allowNull: false, defaultValue: NOW },
  updatedAt: { type: DATE, allowNull: false, defaultValue: NOW }
}

SequelizeCatalogImageModel.init(catalogImageColumns, {
  sequelize,
  modelName: CATALOG_IMAGE_MODEL,
  freezeTableName: true,
  timestamps: true
})

export default SequelizeCatalogImageModel
