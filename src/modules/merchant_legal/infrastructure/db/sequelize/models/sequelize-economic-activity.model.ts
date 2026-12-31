import {
 DataTypes, INTEGER, Model, Optional, STRING, UUIDV4
} from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

export const ECONOMIC_ACTIVITY_MODEL = 'economic_activities'

export enum StateEconomicActivityEnum {
  ACTIVE = 1,
  INACTIVE = 0
}

export interface IEconomicActivityAttributes {
  eaId: string
  eaCode: string
  eaName: string
  eaSection: string
  eaSectionName: string
  eaState: StateEconomicActivityEnum
  eaDatCre: Date
  eaDatMod: Date
}

export type IEconomicActivityCreationAttributes =
  Optional<IEconomicActivityAttributes, 'eaId' | 'eaState' | 'eaDatCre' | 'eaDatMod'>

export class SequelizeEconomicActivityModel
  extends Model<IEconomicActivityAttributes, IEconomicActivityCreationAttributes>
  implements IEconomicActivityAttributes {
  declare eaId: string

  declare eaCode: string

  declare eaName: string

  declare eaSection: string

  declare eaSectionName: string

  declare eaState: StateEconomicActivityEnum

  declare eaDatCre: Date

  declare eaDatMod: Date
}

export const columnsEconomicActivity = {
  eaId: { type: STRING(36), primaryKey: true, defaultValue: UUIDV4, allowNull: false },
  eaCode: { type: STRING(4), allowNull: false, unique: true },
  eaName: { type: STRING(255), allowNull: false },
  eaSection: { type: STRING(1), allowNull: false },
  eaSectionName: { type: STRING(150), allowNull: false },
  eaState: { type: INTEGER, allowNull: false, defaultValue: StateEconomicActivityEnum.ACTIVE },
  eaDatCre: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  eaDatMod: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizeEconomicActivityModel.init(columnsEconomicActivity, {
  sequelize,
  modelName: ECONOMIC_ACTIVITY_MODEL,
  freezeTableName: true,
  timestamps: false
})

export default SequelizeEconomicActivityModel
