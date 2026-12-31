import { createHash } from 'node:crypto'
import type { QueryInterface } from 'sequelize'

import {
 PRODUCT_IMPORT_JOBS, PRODUCT_IMPORT_ROWS, productImportJobColumns, productImportRowColumns
} from './models/sequelize-product-import.models'

const tableOf = (schema: string, tableName: string) => ({ tableName, schema })

/**
 * DDL de la importación masiva por tenant: trabajos y filas. Índices para la idempotencia del trabajo, la unicidad
 * de la fila por número y el filtro paginado por estado o tipo (siempre dentro de un trabajo, en orden de fila).
 */
export async function createProductImportTables (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const ix = 'pim_' + createHash('sha256').update(schemaName).digest('hex').slice(0, 12)

  await qi.sequelize.transaction(async transaction => {
    const jobs = tableOf(schemaName, PRODUCT_IMPORT_JOBS)

    await qi.createTable(jobs, productImportJobColumns, { transaction })
    await qi.addIndex(jobs, ['idempotencyKey'], { unique: true, name: `${ix}_job_idem`, transaction })
    await qi.addIndex(jobs, ['idStore', 'createdAt'], { name: `${ix}_job_recent`, transaction })

    const rows = tableOf(schemaName, PRODUCT_IMPORT_ROWS)

    await qi.createTable(rows, productImportRowColumns, { transaction })
    await qi.addIndex(rows, ['jobId', 'rowNumber'], { unique: true, name: `${ix}_row_number`, transaction })
    await qi.addIndex(rows, ['operationKey'], { unique: true, name: `${ix}_row_op`, transaction })
    await qi.addIndex(rows, ['jobId', 'state', 'rowNumber'], { name: `${ix}_row_state`, transaction })
    await qi.addIndex(rows, ['jobId', 'kind', 'rowNumber'], { name: `${ix}_row_kind`, transaction })
  })
}

const TABLES: ReadonlyArray<readonly [string, Record<string, object>]> = [
  [PRODUCT_IMPORT_JOBS, productImportJobColumns],
  [PRODUCT_IMPORT_ROWS, productImportRowColumns]
]

/**
 * La DDL de este módulo creció mientras se construía (`adjustReason`, `context`, `startedAt`, `result`…): un tenant
 * que creó las tablas con una versión anterior recibe aquí TODA columna del modelo que le falte, no una lista fija.
 * Idempotente; solo agrega columnas (anulables o con valor por defecto) a las tablas de este módulo.
 */
export async function ensureProductImportColumns (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  for (const [tableName, columns] of TABLES) {
    const table = tableOf(schemaName, tableName)
    const existing = await qi.describeTable(table)

    for (const [name, definition] of Object.entries(columns)) {
      if (!(name in existing)) await qi.addColumn(table, name, definition as Parameters<QueryInterface['addColumn']>[2])
    }
  }
}

export async function dropProductImportTables (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  for (const name of [PRODUCT_IMPORT_ROWS, PRODUCT_IMPORT_JOBS]) await qi.dropTable(tableOf(schemaName, name))
}
