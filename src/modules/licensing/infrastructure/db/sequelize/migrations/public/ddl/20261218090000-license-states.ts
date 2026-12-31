import { QueryInterface } from 'sequelize'

import { LICENSE_STATE_TABLE, licenseStateColumns } from '../../../license-state.model'

/** license_states: subscription enrollment and signed permit per store. Idempotent. */
export const up = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  try {
    await queryInterface.describeTable({ tableName: LICENSE_STATE_TABLE, schema: schemaName })

    return
  } catch {
    // missing: create below
  }
  await queryInterface.createTable({ tableName: LICENSE_STATE_TABLE, schema: schemaName }, licenseStateColumns)
}

export const down = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  await queryInterface.dropTable({ tableName: LICENSE_STATE_TABLE, schema: schemaName })
}
