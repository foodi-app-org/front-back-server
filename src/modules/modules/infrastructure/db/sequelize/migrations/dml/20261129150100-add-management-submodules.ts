import { QueryInterface, QueryTypes } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { MODULES_MODEL } from '../../models/sequelize-modules.model'
import { SUB_MODULES_MODEL } from '../../models/sequelize-sub-modules.model'

const SUBMODULES = [
  { smName: 'Roles', view: 'roles', smPath: 'management?tab=roles', smPriority: 1, smIcon: 'IconPlusUser' },
  { smName: 'Empleados', view: 'employees', smPath: 'management?tab=employees', smPriority: 2, smIcon: 'IconUser' }
]

/**
 * Adds "Roles" and "Empleados" under "Usuarios y roles" so each entry is
 * filtered by its own permission view.
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return

  const sequelize = queryInterface.sequelize
  const table = (name: string) => sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${name}"` : `"${schemaName}.${name}"`
  const now = new Date()

  const [parent] = await sequelize.query<{ mId: string }>(
    `SELECT "mId" FROM ${table(MODULES_MODEL)} WHERE "mPath" = 'management' LIMIT 1`,
    { type: QueryTypes.SELECT }
  )

  if (!parent) return

  for (const submodule of SUBMODULES) {
    const [existing] = await sequelize.query<{ smId: string }>(
      `SELECT "smId" FROM ${table(SUB_MODULES_MODEL)} WHERE "smPath" = :path LIMIT 1`,
      { type: QueryTypes.SELECT, replacements: { path: submodule.smPath } }
    )

    if (!existing) {
      await queryInterface.bulkInsert({ tableName: SUB_MODULES_MODEL, schema: schemaName }, [{
        ...submodule, smId: uuidv4(), smState: 1, mId: parent.mId, createdAt: now, updatedAt: now
      }])
    }
  }
}

export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return

  for (const submodule of SUBMODULES) {
    await queryInterface.bulkDelete({ tableName: SUB_MODULES_MODEL, schema: schemaName }, { smPath: submodule.smPath }, {})
  }
}
