import type { QueryInterface } from 'sequelize'

import { ensureProductImportColumns } from '@modules/product_imports/infrastructure/db/sequelize/product-imports-schema'

/**
 * D-01 (auditoría 2026-12): columnas `purchaseTaxCode` y `costIncludesTax` de las filas de importación. Incremental e
 * idempotente: solo agrega las columnas del modelo que falten (anulables). Instalación nueva: las crea la migración base.
 */
async function exists (qi: QueryInterface, schema: string, tableName: string): Promise<boolean> {
  try {
    await qi.describeTable({ schema, tableName })
    return true
  } catch { return false }
}

export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  if (await exists(qi, schema, 'product_import_rows')) await ensureProductImportColumns(qi, schema)
}

/** Sin reversa destructiva: columnas anulables que versiones anteriores ignoran. */
export async function down (): Promise<void> {}
