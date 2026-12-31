import { QueryInterface } from 'sequelize'

import { ECONOMIC_ACTIVITY_MODEL } from '../../../models/sequelize-economic-activity.model'
import {
  columnsStoreEconomicActivity,
  columnsStoreLegalProfile,
  STORE_ECONOMIC_ACTIVITY_MODEL,
  STORE_LEGAL_PROFILE_MODEL
} from '../../../models/sequelize-store-legal-profile.model'

/**
 * Creates `store_legal_profiles` (1:1 with stores) and
 * `store_economic_activities` (stores N:M economic_activities).
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  await queryInterface.createTable({ tableName: STORE_LEGAL_PROFILE_MODEL, schema: schemaName }, columnsStoreLegalProfile)
  await queryInterface.createTable({ tableName: STORE_ECONOMIC_ACTIVITY_MODEL, schema: schemaName }, {
    ...columnsStoreEconomicActivity,
    eaId: {
      ...columnsStoreEconomicActivity.eaId,
      references: { model: { tableName: ECONOMIC_ACTIVITY_MODEL, schema: schemaName }, key: 'eaId' },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT'
    }
  })
  await queryInterface.addIndex(
    { tableName: STORE_ECONOMIC_ACTIVITY_MODEL, schema: schemaName },
    ['idStore', 'eaId'],
    { unique: true, name: 'store_economic_activities_store_ea_uq' }
  )
}

export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  await queryInterface.dropTable({ tableName: STORE_ECONOMIC_ACTIVITY_MODEL, schema: schemaName })
  await queryInterface.dropTable({ tableName: STORE_LEGAL_PROFILE_MODEL, schema: schemaName })
}
