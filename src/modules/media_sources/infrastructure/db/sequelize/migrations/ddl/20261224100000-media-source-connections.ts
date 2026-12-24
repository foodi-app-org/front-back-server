import type { QueryInterface } from 'sequelize'

import { MEDIA_SOURCE_CONNECTION_MODEL, mediaSourceConnectionColumns } from '../../models/sequelize-media-source-connection.model'

/** Connection of the store with external galleries (Instagram). New table, idempotent. */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  const table = { tableName: MEDIA_SOURCE_CONNECTION_MODEL, schema: schemaName }

  try {
    await queryInterface.describeTable(table)
  } catch {
    await queryInterface.createTable(table, mediaSourceConnectionColumns)
  }
}

export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  await queryInterface.dropTable({ tableName: MEDIA_SOURCE_CONNECTION_MODEL, schema: schemaName })
}
