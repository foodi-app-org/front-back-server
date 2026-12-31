import { QueryInterface } from 'sequelize'

import { columnsEconomicActivity, ECONOMIC_ACTIVITY_MODEL } from '../../../models/sequelize-economic-activity.model'

/**
 * Creates the `economic_activities` (CIIU catalog) table.
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  await queryInterface.createTable({ tableName: ECONOMIC_ACTIVITY_MODEL, schema: schemaName }, columnsEconomicActivity)
}

export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  await queryInterface.dropTable({ tableName: ECONOMIC_ACTIVITY_MODEL, schema: schemaName })
}
