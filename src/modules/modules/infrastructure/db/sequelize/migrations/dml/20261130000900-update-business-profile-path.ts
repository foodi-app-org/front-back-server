import { QueryInterface } from 'sequelize'

import { SUB_MODULES_MODEL } from '../../models/sequelize-sub-modules.model'

const OLD_PATH = 'merchant'
const NEW_PATH = 'configuration/business'

/**
 * "Perfil del negocio" pointed to /merchant (store onboarding).
 * Repoints it to /configuration/business, which redirects to the store page.
 * No updatedAt here: a JS Date in bulkUpdate is stored as an integer by SQLite.
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  await queryInterface.bulkUpdate(
    { tableName: SUB_MODULES_MODEL, schema: schemaName },
    { smPath: NEW_PATH },
    { smPath: OLD_PATH }
  )
}

export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  await queryInterface.bulkUpdate(
    { tableName: SUB_MODULES_MODEL, schema: schemaName },
    { smPath: OLD_PATH },
    { smPath: NEW_PATH }
  )
}
