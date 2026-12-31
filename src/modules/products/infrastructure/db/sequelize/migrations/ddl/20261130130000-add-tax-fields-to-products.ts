import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * TAX-2.2: categoría fiscal del producto (`taxCode`) y si su precio incluye el impuesto
 * (`priceIncludesTax`). Ambas nullable y SIN backfill: null = hereda el perfil fiscal de la
 * tienda, así que las filas existentes conservan el comportamiento actual.
 *
 * También en `product_models_sold`, que hereda `columnsProduct` en su modelo: sin la columna,
 * los SELECT del modelo vendido fallarían. El snapshot fiscal de la venta (taxRate, taxBase,
 * taxAmount…) llega en la Fase 2b.
 *
 * Aditiva e idempotente: tabla inexistente o columna presente → no hace nada.
 */
const TABLES = ['product_models', 'product_models_sold'] as const
const COLUMNS = {
  taxCode: { type: DataTypes.STRING(20), allowNull: true },
  priceIncludesTax: { type: DataTypes.BOOLEAN, allowNull: true }
} as const
const describe = async (qi: QueryInterface, table: { tableName: string, schema: string }): Promise<Record<string, unknown> | null> => {
  try {
    return await qi.describeTable(table)
  } catch {
    return null // La tabla aún no existe: la crea su migración/sync con el modelo actual.
  }
}

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  for (const tableName of TABLES) {
    const table = { tableName, schema: schemaName }
    const columns = await describe(qi, table)

    if (!columns) continue
    for (const [column, definition] of Object.entries(COLUMNS)) {
      if (!(column in columns)) await qi.addColumn(table, column, { ...definition })
    }
  }
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  for (const tableName of TABLES) {
    const table = { tableName, schema: schemaName }
    const columns = await describe(qi, table)

    if (!columns) continue
    for (const column of Object.keys(COLUMNS)) {
      if (column in columns) await qi.removeColumn(table, column)
    }
  }
}
