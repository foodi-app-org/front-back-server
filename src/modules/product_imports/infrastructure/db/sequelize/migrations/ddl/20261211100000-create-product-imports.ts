import type { QueryInterface } from 'sequelize'

import { createProductImportTables, dropProductImportTables, ensureProductImportColumns } from '@modules/product_imports/infrastructure/db/sequelize/product-imports-schema'

/** Importación masiva de productos: trabajos y filas por comercio. Idempotente: si la tabla ya existe se omite. */
async function exists (qi: QueryInterface, schema: string, tableName: string): Promise<boolean> {
  try {
    await qi.describeTable({ schema, tableName })
    return true
  } catch { return false }
}

export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  if (!await exists(qi, schema, 'product_import_jobs')) await createProductImportTables(qi, schema)
  else await ensureProductImportColumns(qi, schema)
}

export async function down (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  await dropProductImportTables(qi, schema)
}
