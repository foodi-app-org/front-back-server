import { QueryTypes } from 'sequelize'

import { businessDate } from '@modules/accounting/domain/journal'
import { sequelizeStockHistoryProbe, tableHasColumns } from '@modules/stock/infrastructure/stock-history-source'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { getTenantName } from '@shared/utils/tenant.utils'

import type { BucketAssigner } from '../../domain/metrics/metric-sources'

type TableName = (name: string) => string

export interface LedgerFlowQuery {
  /** Condición sobre `e` (asiento), `l` (línea) y `a` (cuenta). */
  where: (table: TableName) => string
  params?: Record<string, unknown>
}

/** Si el comercio ya tiene esa tabla del libro (los que aún no estrenan contabilidad no la tienen). */
export const hasLedgerTable = async (storeId: string, table: string, column: string): Promise<boolean> =>
  await tableHasColumns(sequelizeStockHistoryProbe(connect(), getTenantName(storeId)), table, [column])

/**
 * Σ (débito − crédito) por intervalo de los asientos que cumplan la condición. Sale del libro diario para coincidir con el
 * estado de resultados. La fecha contable manda; dentro de ese día se usa la hora del registro.
 * La base agrupa por día y hora: a lo sumo 24 filas por día, no una por venta.
 */
export async function loadLedgerFlow (storeId: string, buckets: BucketAssigner, query: LedgerFlowQuery): Promise<Map<string, bigint>> {
  const out = new Map<string, bigint>()

  // Sin libro diario no hay nada que sumar. Cualquier otro fallo se propaga: callarlo daría una ganancia falsa.
  if (!await hasLedgerTable(storeId, 'journal_entries', 'sourceType')) return out
  const sql = sequelizeSqlPort(storeId)
  const table: TableName = name => sql.table(name)
  // SQL plano: el libro diario no tiene modelos.
  const rows = await connect().query<{ date: string, createdAt: string | Date, net: string | number }>(
    `SELECT e."accountingDate" AS "date", MIN(e."createdAt") AS "createdAt", CAST(SUM(l."debitMinor" - l."creditMinor") AS TEXT) AS "net"
       FROM ${table('journal_entries')} e
       INNER JOIN ${table('journal_entry_lines')} l ON l."entryId" = e."id"
       INNER JOIN ${table('accounting_accounts')} a ON a."id" = l."accountId"
      WHERE e."idStore" = :store AND e."accountingDate" >= :from AND e."accountingDate" <= :to AND (${query.where(table)})
      GROUP BY e."accountingDate", SUBSTR(CAST(e."createdAt" AS TEXT), 1, 13)`,
    { type: QueryTypes.SELECT, replacements: { ...query.params, store: storeId, ...buckets.accountingDates } })

  for (const row of rows) {
    const date = String(row.date).slice(0, 10)
    const at = new Date(row.createdAt)
    const key = (businessDate(at) === date ? buckets.keyOfInstant(at) : null) ?? buckets.keyOfAccountingDate(date)

    if (key !== null) out.set(key, (out.get(key) ?? 0n) + BigInt(String(row.net ?? '0').split('.')[0]))
  }

  return out
}
