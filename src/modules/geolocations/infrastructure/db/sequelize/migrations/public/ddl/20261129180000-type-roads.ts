import { QueryInterface } from 'sequelize'

import { columnsTypeRoad, TYPE_ROAD_MODEL } from '../../../models/sequelize-type-road.model'

/**
 * Creates the `typeroads` table in the provided schema.
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  await queryInterface.createTable({ tableName: TYPE_ROAD_MODEL, schema: schemaName }, columnsTypeRoad)
}

/**
 * Drops the `typeroads` table.
 */
export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  await queryInterface.dropTable({ tableName: TYPE_ROAD_MODEL, schema: schemaName })
}
