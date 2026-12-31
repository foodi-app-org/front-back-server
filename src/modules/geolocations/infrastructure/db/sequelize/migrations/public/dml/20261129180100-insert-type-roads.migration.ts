import { LogInfo } from '@shared/utils/logger.utils'
import { QueryInterface } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { StateTypeRoadEnum, TYPE_ROAD_MODEL } from '../../../models/sequelize-type-road.model'

const TYPE_ROADS = [
  'Avenida', 'Calle', 'Boulevard', 'Carretera', 'Plaza', 'Camino', 'Diagonal',
  'Carrera', 'Transversal', 'Circular', 'Autopista', 'Vía', 'Trocha'
]

/**
 * Inserts the default road types into `typeroads`.
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  const now = new Date()

  await queryInterface.bulkInsert(
    { schema: schemaName, tableName: TYPE_ROAD_MODEL },
    TYPE_ROADS.map(rName => ({
      rId: uuidv4(),
      rName,
      rState: StateTypeRoadEnum.ACTIVE,
      rDatCre: now,
      rDatMod: now
    }))
  )
  LogInfo('Type roads inserted successfully.')
}

/**
 * Deletes only the inserted road types.
 */
export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  await queryInterface.bulkDelete(
    { schema: schemaName, tableName: TYPE_ROAD_MODEL },
    { rName: TYPE_ROADS },
    {}
  )
}
