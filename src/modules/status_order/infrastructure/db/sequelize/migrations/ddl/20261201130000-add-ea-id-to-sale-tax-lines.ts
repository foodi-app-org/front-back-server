import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * R5.04 (MUL-4): unidad de negocio (`eaId`) de cada fila del desglose por tarifa. Nullable y SIN
 * backfill: ventas históricas y filas cuya tarifa mezcla varias actividades quedan en null.
 *
 * Aditiva e idempotente: tabla inexistente o columna presente → no hace nada.
 */
const COLUMNS: Record<string, Record<string, { type: DataTypes.AbstractDataType, allowNull: true }>> = {
  sale_tax_lines: {
    eaId: { type: DataTypes.STRING(36), allowNull: true }
  }
}
const describe = async (qi: QueryInterface, table: { tableName: string, schema: string }): Promise<Record<string, unknown> | null> => {
  try {
    return await qi.describeTable(table)
  } catch {
    return null // La tabla aún no existe: la crea su migración/sync con el modelo actual.
  }
}

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  for (const [tableName, columnsToAdd] of Object.entries(COLUMNS)) {
    const table = { tableName, schema: schemaName }
    const columns = await describe(qi, table)

    if (!columns) continue
    for (const [column, definition] of Object.entries(columnsToAdd)) {
      if (!(column in columns)) await qi.addColumn(table, column, { ...definition })
    }
  }
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  for (const [tableName, columnsToRemove] of Object.entries(COLUMNS)) {
    const table = { tableName, schema: schemaName }
    const columns = await describe(qi, table)

    if (!columns) continue
    for (const column of Object.keys(columnsToRemove)) {
      if (column in columns) await qi.removeColumn(table, column)
    }
  }
}
