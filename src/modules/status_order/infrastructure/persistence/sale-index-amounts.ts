import type { SqlPort } from '@shared/infrastructure/persistence/partitioning'

import { salePartitionKeys, salePartitionTables } from './sale-history.views'

/**
 * Money a sale carries in sale_index, in integer minor units, as expressions over its header
 * (alias given by the caller). Single definition for the INSERT that registers the sale, the
 * partition trigger that keeps them in step with the header, the backfill and the reconciliation.
 * Same rules as the total-sales KPI: gross = totalProductsPrice, discount = discountAmount as
 * stored, net = netTotal (or gross for old sales without it).
 */
export const SALE_INDEX_AMOUNT_COLUMNS = ['grossMinor', 'discountMinor', 'netMinor'] as const
export type SaleIndexAmount = typeof SALE_INDEX_AMOUNT_COLUMNS[number]

/** SQLite INTEGER is 64-bit; Postgres needs BIGINT (a sale above ~21M in major units overflows INT4). */
export function saleIndexAmountSql (header: string, dialect: 'sqlite' | 'postgres' = 'sqlite'): Record<SaleIndexAmount, string> {
  const int = dialect === 'postgres' ? 'BIGINT' : 'INTEGER'

  return {
    grossMinor: `CAST(ROUND(100 * COALESCE(${header}."totalProductsPrice", 0)) AS ${int})`,
    discountMinor: `CAST(ROUND(100 * COALESCE(${header}."discountAmount", 0)) AS ${int})`,
    netMinor: `CAST(ROUND(100 * COALESCE(${header}."netTotal", ${header}."totalProductsPrice", 0)) AS ${int})`
  }
}

/**
 * Copies the amounts of every sale's header into sale_index, partition by partition (one UPDATE
 * each, in the caller's transaction). For migrations and repairs; returns the rows updated.
 */
export async function backfillSaleIndexAmounts (
  tx: { query: SqlPort['query'], table: (name: string) => string },
  dialect: 'sqlite' | 'postgres' = 'sqlite'
): Promise<number> {
  const index = tx.table('sale_index')
  let updated = 0

  for (const part of await salePartitionTables(tx, await salePartitionKeys(tx, { all: true }))) {
    const amounts = saleIndexAmountSql('o', dialect)
    const rows = await tx.query<{ n: number | string }>(`SELECT COUNT(*) AS "n" FROM ${index} WHERE "partitionKey" = :key`, { key: part.key })

    await tx.query(`UPDATE ${index} SET (${SALE_INDEX_AMOUNT_COLUMNS.map(c => `"${c}"`).join(', ')}) =
      (SELECT ${SALE_INDEX_AMOUNT_COLUMNS.map(c => amounts[c]).join(', ')} FROM ${part.sale} o WHERE o."saleNo" = ${index}."saleNo")
      WHERE "partitionKey" = :key`, { key: part.key })
    updated += Number(rows[0]?.n ?? 0)
  }

  return updated
}

/** Sales whose sale_index amounts differ from their header (should be none): read only, partition by partition. */
export async function compareSaleIndexAmounts (
  tx: { query: SqlPort['query'], table: (name: string) => string },
  dialect: 'sqlite' | 'postgres' = 'sqlite',
  limit = 20
): Promise<Array<{ saleId: string, partitionKey: string }>> {
  const index = tx.table('sale_index')
  const out: Array<{ saleId: string, partitionKey: string }> = []

  for (const part of await salePartitionTables(tx, await salePartitionKeys(tx, { all: true }))) {
    const amounts = saleIndexAmountSql('o', dialect)
    const rows = await tx.query<{ saleId: string }>(`SELECT x."saleId" AS "saleId" FROM ${index} x
      LEFT JOIN ${part.sale} o ON o."saleNo" = x."saleNo"
      WHERE x."partitionKey" = :key AND (o."saleNo" IS NULL OR ${SALE_INDEX_AMOUNT_COLUMNS.map(c => `x."${c}" <> ${amounts[c]}`).join(' OR ')})
      LIMIT ${Math.trunc(limit)}`, { key: part.key })

    out.push(...rows.map(row => ({ saleId: row.saleId, partitionKey: part.key })))
    if (out.length >= limit) break
  }

  return out.slice(0, limit)
}
