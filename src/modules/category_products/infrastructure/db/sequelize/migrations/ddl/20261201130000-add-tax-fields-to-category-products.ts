import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * R5.01/R5.02 (MUL-1/MUL-5): impuesto por defecto de la categoría (`taxCode`) y su unidad de negocio
 * (`eaId`, actividad económica CIIU de la tienda). Nullable y SIN backfill: null = hereda (actividad →
 * tienda), así que las categorías existentes conservan el comportamiento actual.
 *
 * Aditiva e idempotente: tabla inexistente o columna presente → no hace nada.
 */
const COLUMNS: Record<string, Record<string, { type: DataTypes.AbstractDataType, allowNull: true }>> = {
  category_products: {
    taxCode: { type: DataTypes.STRING(20), allowNull: true },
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
