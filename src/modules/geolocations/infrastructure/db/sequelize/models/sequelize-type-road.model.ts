import {
 DataTypes, INTEGER, Model, Optional, STRING, UUIDV4
} from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

export const TYPE_ROAD_MODEL = 'typeroads'

export enum StateTypeRoadEnum {
  ACTIVE = 1,
  INACTIVE = 0
}

export interface ITypeRoadAttributes {
  rId: string
  rName: string
  rState: StateTypeRoadEnum
  rDatCre: Date
  rDatMod: Date
}

export type ITypeRoadCreationAttributes = Optional<ITypeRoadAttributes, 'rId' | 'rState' | 'rDatCre' | 'rDatMod'>

export class SequelizeTypeRoadModel
  extends Model<ITypeRoadAttributes, ITypeRoadCreationAttributes>
  implements ITypeRoadAttributes {
  declare rId: string

  declare rName: string

  declare rState: StateTypeRoadEnum

  declare rDatCre: Date

  declare rDatMod: Date
}

export const columnsTypeRoad = {
  rId: {
    type: STRING(36),
    primaryKey: true,
    defaultValue: UUIDV4,
    allowNull: false
  },
  rName: {
    type: STRING(100),
    allowNull: false
  },
  rState: {
    type: INTEGER,
    allowNull: false,
    defaultValue: StateTypeRoadEnum.ACTIVE
  },
  rDatCre: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  },
  rDatMod: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  }
}

SequelizeTypeRoadModel.init(columnsTypeRoad, {
  sequelize,
  modelName: TYPE_ROAD_MODEL,
  freezeTableName: true,
  timestamps: false
})

export default SequelizeTypeRoadModel
