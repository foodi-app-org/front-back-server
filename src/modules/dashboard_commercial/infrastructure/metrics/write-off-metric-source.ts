import { sequelizeSqlPort, type SqlPort } from '@shared/infrastructure/persistence/partitioning'
import { getTenantName } from '@shared/utils/tenant.utils'

import type {
 BucketAssigner, MetricRange, WriteOffMetricSource
} from '../../domain/metrics/metric-sources'

/** Cuenta de pérdidas de inventario (mermas y vencidos): Dr 519530 / Cr 1435 al ajustar a la baja. */
export const INVENTORY_LOSSES_ACCOUNT = '519530'

const ensured = new Set<string>()

/**
 * Los índices del libro diario por fecha contable y por cuenta ya existen en su DDL; los comercios
 * creados antes los reciben aquí (idempotente, una vez por proceso).
 */
async function ensureLedgerIndexes (storeId: string, sql: SqlPort): Promise<void> {
  if (ensured.has(storeId)) return
  const schema = getTenantName(storeId)
  const name = (suffix: string): string => sql.dialect === 'postgres' ? suffix : `${schema}.${suffix}`

  try {
    await sql.exec(`CREATE INDEX IF NOT EXISTS "${name('journal_entries_date')}" ON ${sql.table('journal_entries')}("idStore","accountingDate","number")`)
    await sql.exec(`CREATE INDEX IF NOT EXISTS "${name('journal_lines_account')}" ON ${sql.table('journal_entry_lines')}("accountId","entryId")`)
    ensured.add(storeId)
  } catch { /* sin libro diario (aún no migrado): la consulta devolverá vacío */ }
}

/**
 * Fuente de mermas: Σ (débito − crédito) de la cuenta 519530 por fecha contable del asiento (los
 * reversos restan). SQL plano porque el libro diario no tiene modelos Sequelize y se agrega con join y
 * GROUP BY; usa los índices (cuenta → asiento) y (comercio, fecha contable).
 */
export function createWriteOffMetricSource (storeId: string, sql: SqlPort = sequelizeSqlPort(storeId)): WriteOffMetricSource {
  return {
    async load (_range: MetricRange, buckets: BucketAssigner): Promise<Map<string, bigint>> {
      await ensureLedgerIndexes(storeId, sql)
      let rows: Array<{ date: string, net: string | number }> = []

      try {
        // La cuenta primero: sus líneas son pocas y se leen por (cuenta, asiento); partir de la fecha recorrería todos los asientos del periodo.
        const [account] = await sql.query<{ id: string }>(
          `SELECT "id" FROM ${sql.table('accounting_accounts')} WHERE "idStore" = :store AND "code" = :code`, { store: storeId, code: INVENTORY_LOSSES_ACCOUNT })

        if (!account) return new Map()
        rows = await sql.query<{ date: string, net: string | number }>(
          `SELECT e."accountingDate" AS "date", CAST(SUM(l."debitMinor" - l."creditMinor") AS TEXT) AS "net"
             FROM ${sql.table('journal_entry_lines')} l
             INNER JOIN ${sql.table('journal_entries')} e ON e."id" = l."entryId" AND e."idStore" = :store
            WHERE l."accountId" = :accountId AND e."accountingDate" >= :from AND e."accountingDate" <= :to
            GROUP BY e."accountingDate"`,
          { store: storeId, accountId: account.id, from: buckets.accountingDates.from, to: buckets.accountingDates.to })
      } catch { return new Map() }
      const out = new Map<string, bigint>()

      for (const row of rows) {
        const key = buckets.keyOfAccountingDate(String(row.date))

        if (key !== null) out.set(key, (out.get(key) ?? 0n) + BigInt(String(row.net ?? '0').split('.')[0]))
      }

      return out
    }
  }
}
