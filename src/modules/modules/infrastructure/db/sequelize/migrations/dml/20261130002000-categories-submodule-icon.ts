import { QueryInterface } from 'sequelize'

import { SUB_MODULES_MODEL } from '../../models/sequelize-sub-modules.model'

const PATH = 'categories'

/**
 * "Categorías" used the same grid icon as "Catálogo" (IconBox). Gives it its
 * own icon (stacked layers). No updatedAt: a JS Date in bulkUpdate is stored
 * as an integer by SQLite.
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  await queryInterface.bulkUpdate(
    { tableName: SUB_MODULES_MODEL, schema: schemaName },
    { smIcon: 'IconCategorie' },
    { smPath: PATH }
  )
}

export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  await queryInterface.bulkUpdate(
    { tableName: SUB_MODULES_MODEL, schema: schemaName },
    { smIcon: 'IconBox' },
    { smPath: PATH }
  )
}
