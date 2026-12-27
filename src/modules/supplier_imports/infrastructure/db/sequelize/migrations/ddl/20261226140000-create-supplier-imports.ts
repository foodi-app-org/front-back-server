import type { QueryInterface } from 'sequelize'

import { createSupplierImportTables, dropSupplierImportTables } from '@modules/supplier_imports/infrastructure/db/sequelize/supplier-imports-schema'

async function exists (qi: QueryInterface, schema: string, tableName: string): Promise<boolean> {
  try {
    await qi.describeTable({ schema, tableName })

    return true
  } catch { return false }
}

/** Importación masiva de proveedores: trabajos y filas por comercio. Idempotente: si la tabla ya existe se omite. */
export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  if (await exists(qi, schema, 'supplier_import_jobs')) return
  await createSupplierImportTables(qi, schema)
}

export async function down (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  await dropSupplierImportTables(qi, schema)
}
