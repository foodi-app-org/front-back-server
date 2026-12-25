import { DataTypes, type QueryInterface } from 'sequelize'

import { NOTIFICATION_OPTOUTS_TABLE } from '../../models/sequelize-order-notification.models'

const COLUMN = 'optedOut'

/** Null si la tabla no existe. (`tableExists` de Sequelize no reconoce el prefijo del comercio en SQLite.) */
const columnsOf = async (qi: QueryInterface, table: { tableName: string, schema: string }): Promise<Record<string, unknown> | null> => {
  try {
    return await qi.describeTable(table)
  } catch (error) {
    if (/no description found|no such table|does not exist/i.test(error instanceof Error ? error.message : String(error))) return null
    throw error
  }
}

/**
 * Revertir una baja de avisos conserva la fila (quién y cuándo). Aditiva, por comercio e idempotente:
 * hasta aquí una fila significaba «dado de baja», y el valor por defecto conserva ese significado.
 * Sin tabla no hace nada: nace en 20261224210000-order-notifications, que ya declara la columna.
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const table = { tableName: NOTIFICATION_OPTOUTS_TABLE, schema: schemaName }
  const columns = await columnsOf(qi, table)

  if (columns && !(COLUMN in columns)) await qi.addColumn(table, COLUMN, { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true })
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const table = { tableName: NOTIFICATION_OPTOUTS_TABLE, schema: schemaName }
  const columns = await columnsOf(qi, table)

  if (!columns || !(COLUMN in columns)) return
  const name = qi.sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${NOTIFICATION_OPTOUTS_TABLE}"` : `"${schemaName}.${NOTIFICATION_OPTOUTS_TABLE}"`

  // Sin la columna, toda fila vuelve a significar «dado de baja»: se retiran las bajas revertidas.
  await qi.sequelize.query(`DELETE FROM ${name} WHERE "${COLUMN}" = ${qi.sequelize.getDialect() === 'postgres' ? 'FALSE' : '0'}`)
  await qi.removeColumn(table, COLUMN)
}
