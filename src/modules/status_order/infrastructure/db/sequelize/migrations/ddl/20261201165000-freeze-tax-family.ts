import {
 DataTypes, type QueryInterface, type Transaction
} from 'sequelize'

import { PG_LOCK_TIMEOUT, withLockRetry } from '../../../../../../../shared/infrastructure/db/sequelize/migrations/lock-retry'
import { SALE_TAX_LINE_MODEL } from '../../models/sequelize-sale-tax-line.model'

/**
 * R9.06 (DAT-5/DIAN-8): congela la familia y el tributo DIAN del código vendido. Aditiva, nullable, idempotente
 * y SIN backfill: las ventas anteriores quedan en null y el reporte usa el catálogo como fallback.
 * - product_models_sold: taxFamily, taxDianCode.
 * - sale_tax_lines: family, dianCode.
 */
const COLUMNS = {
  product_models_sold: { taxFamily: { type: DataTypes.STRING(10), allowNull: true }, taxDianCode: { type: DataTypes.STRING(4), allowNull: true } },
  [SALE_TAX_LINE_MODEL]: { family: { type: DataTypes.STRING(10), allowNull: true }, dianCode: { type: DataTypes.STRING(4), allowNull: true } }
} as const
const missingTable = (error: unknown): boolean =>
  /no description found|no such table|does not exist|unknown table|no table/i.test(error instanceof Error ? error.message : String(error))

/**
 * H3/H6 (lote 5): en Postgres todo en una transacción con `SET LOCAL lock_timeout = '5s'`, con 3 intentos
 * (withLockRetry). Corre ANTES de las migraciones de UNIQUE/FK (165000 < 170000): los modelos declaran estas
 * columnas, así que nunca quedan detrás de una migración que puede fallar. Si tras los reintentos sigue sin
 * lock, LANZA: la migración no queda registrada, el tenant-runner marca el tenant como desactualizado
 * (register-sale responde TENANT_SCHEMA_OUTDATED) y lo reintenta en segundo plano con backoff (N30).
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  if (qi.sequelize.getDialect() === 'postgres') {
    await withLockRetry(async () => {
      await qi.sequelize.transaction(async transaction => {
        await qi.sequelize.query(PG_LOCK_TIMEOUT, { transaction })
        await apply(qi, schemaName, [{ transaction }])
      })
    })

    return
  }
  await apply(qi, schemaName, [])
}

async function apply (qi: QueryInterface, schemaName: string, tx: [] | [{ transaction: Transaction }]): Promise<void> {
  for (const [tableName, definitions] of Object.entries(COLUMNS)) {
    const table = { tableName, schema: schemaName }
    let columns: Record<string, unknown>

    try { columns = await qi.describeTable(table) } catch (error) { if (missingTable(error)) continue; throw error }
    for (const [column, definition] of Object.entries(definitions)) {
      if (!(column in columns)) await qi.addColumn(table, column, { ...definition }, ...tx)
    }
  }
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  for (const [tableName, definitions] of Object.entries(COLUMNS)) {
    const table = { tableName, schema: schemaName }
    const columns = await qi.describeTable(table).catch(() => null)

    if (!columns) continue
    for (const column of Object.keys(definitions)) if (column in columns) await qi.removeColumn(table, column)
  }
}
