import { createHash } from 'node:crypto'
import type { QueryInterface } from 'sequelize'

import {
 SUPPLIER_IMPORT_JOBS, SUPPLIER_IMPORT_ROWS, supplierImportJobColumns, supplierImportRowColumns
} from './models/sequelize-supplier-import.models'

/** DDL de la importación de proveedores por tenant: trabajos y filas, con los índices de idempotencia, orden y filtro por estado. */
export async function createSupplierImportTables (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const ix = 'sim_' + createHash('sha256').update(schema).digest('hex').slice(0, 12)

  await qi.sequelize.transaction(async transaction => {
    const jobs = { tableName: SUPPLIER_IMPORT_JOBS, schema }

    await qi.createTable(jobs, supplierImportJobColumns, { transaction })
    await qi.addIndex(jobs, ['idempotencyKey'], { unique: true, name: `${ix}_job_idem`, transaction })
    await qi.addIndex(jobs, ['idStore', 'createdAt'], { name: `${ix}_job_recent`, transaction })

    const rows = { tableName: SUPPLIER_IMPORT_ROWS, schema }

    await qi.createTable(rows, supplierImportRowColumns, { transaction })
    await qi.addIndex(rows, ['jobId', 'rowNumber'], { unique: true, name: `${ix}_row_number`, transaction })
    await qi.addIndex(rows, ['jobId', 'state', 'rowNumber'], { name: `${ix}_row_state`, transaction })
  })
}

export async function dropSupplierImportTables (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  for (const tableName of [SUPPLIER_IMPORT_ROWS, SUPPLIER_IMPORT_JOBS]) await qi.dropTable({ tableName, schema })
}
