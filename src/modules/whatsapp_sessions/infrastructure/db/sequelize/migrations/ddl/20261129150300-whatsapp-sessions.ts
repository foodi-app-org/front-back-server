import { QueryInterface } from 'sequelize'

import { WHATSAPP_SESSION_TABLE, whatsappSessionColumns } from '../../models/sequelize-whatsapp-session.model'

export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  try {
    await queryInterface.describeTable({ tableName: WHATSAPP_SESSION_TABLE, schema: schemaName })

    return
  } catch {
    // Table does not exist yet.
  }

  await queryInterface.createTable({ tableName: WHATSAPP_SESSION_TABLE, schema: schemaName }, whatsappSessionColumns)
}

export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  await queryInterface.dropTable({ tableName: WHATSAPP_SESSION_TABLE, schema: schemaName })
}
