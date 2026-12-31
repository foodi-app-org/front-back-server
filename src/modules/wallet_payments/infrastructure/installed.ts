import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'
import { QueryTypes, type Transaction } from 'sequelize'

const installed = new Set<string>()

/**
 * Un comercio cuya migración no corrió debe poder vender. Se consulta el catálogo del motor (sin modelo, por eso SQL) y no
 * se captura el error: en PostgreSQL una consulta fallida aborta la transacción de la venta.
 */
export async function isInstalled (storeId: string, transaction?: Transaction): Promise<boolean> {
  const schema = getTenantName(storeId)

  if (installed.has(schema)) return true
  const db = connect()
  const rows = db.getDialect() === 'postgres'
    ? await db.query('SELECT 1 AS "found" FROM information_schema.tables WHERE table_schema = :schema AND table_name = \'wallet_events\'', { type: QueryTypes.SELECT, replacements: { schema }, transaction })
    : await db.query('SELECT 1 AS "found" FROM sqlite_master WHERE type = \'table\' AND name = :name', { type: QueryTypes.SELECT, replacements: { name: `${schema}.wallet_events` }, transaction })

  if (rows.length) installed.add(schema)

  return rows.length > 0
}
