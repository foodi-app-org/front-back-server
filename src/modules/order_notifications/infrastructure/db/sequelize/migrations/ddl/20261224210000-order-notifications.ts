import { createHash } from 'node:crypto'
import type { ModelAttributes, QueryInterface } from 'sequelize'

import {
  NOTIFICATION_OPTOUTS_TABLE, NOTIFICATION_SETTINGS_TABLE, NOTIFICATION_STAGES_TABLE, notificationColumns, NOTIFICATIONS_TABLE,
optOutColumns, settingsColumns, stageColumns
} from '../../models/sequelize-order-notification.models'

const TABLES: ReadonlyArray<[string, ModelAttributes]> = [
  [NOTIFICATION_SETTINGS_TABLE, settingsColumns],
  [NOTIFICATION_STAGES_TABLE, stageColumns],
  [NOTIFICATION_OPTOUTS_TABLE, optOutColumns],
  [NOTIFICATIONS_TABLE, notificationColumns]
]

/**
 * Avisos de seguimiento de pedidos. Aditiva, por comercio e idempotente (createTable e índices
 * con IF NOT EXISTS). Sin filas: el comercio no avisa nada hasta activarlo.
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  // En SQLite los nombres de índice son globales al archivo: llevan la huella del comercio.
  const prefix = `ont_${createHash('sha256').update(schemaName).digest('hex').slice(0, 12)}`
  const table = qi.sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${NOTIFICATIONS_TABLE}"` : `"${schemaName}.${NOTIFICATIONS_TABLE}"`

  await qi.sequelize.transaction(async transaction => {
    for (const [tableName, columns] of TABLES) await qi.createTable({ schema: schemaName, tableName }, columns, { transaction })
    const index = async (name: string, columns: string, unique = false): Promise<void> => {
      await qi.sequelize.query(`CREATE ${unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS "${prefix}_${name}" ON ${table} (${columns})`, { transaction })
    }

    await index('key', '"dedupeKey"', true)
    await index('order', '"pCodeRef", "createdAtMs"')
    await index('due', '"status", "nextAttemptAtMs"')
  })
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  for (const [tableName] of [...TABLES].reverse()) await qi.dropTable({ schema: schemaName, tableName })
}
