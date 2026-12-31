import { partitionRouter } from '@modules/partitioning/main/partition-catalog'
import type { SqlPort } from '@shared/infrastructure/persistence/partitioning'

import type { TransactionPort } from '../../../cash_management/domain/repositories/cash.repository'
import type {
  SaleChargeRow, SaleHeaderRow, SaleLineTaxRow, SaleRecordsReader, SaleTaxBreakdownRow, SaleTaxHeaderRow, SoldExtraRow, SoldLineRow, UnpaidSaleRow
} from '../../domain/ports/sale-records.port'

/**
 * SaleRecordsReader over the light history (ADR-P10): a sale is located in `sale_index` and read
 * from its own partition. The only place other modules' reads of sales live.
 */
const TABLE = /^[a-z][a-z0-9_]{0,95}$/

/** The caller's transaction port, able to name partition tables (their names carry digits). */
function partitionPort (tx: TransactionPort): SqlPort {
  const anchor = tx.table('sale_index')
  const dialect = anchor.includes('"."') ? 'postgres' : 'sqlite'

  return {
    dialect,
    query: (sql, params) => tx.query(sql, params),
    exec: (sql, params) => tx.exec(sql, params),
    table: name => {
      if (!TABLE.test(name)) throw new Error(`Nombre de tabla inválido: ${name}`)

      return anchor.replace(/sale_index"$/, `${name}"`)
    }
  }
}

interface Located { saleId: string, pCodeRef: string, partitionKey: string, saleNo: number }

async function locate (sql: SqlPort, by: 'saleId' | 'pCodeRef', value: string): Promise<Located | null> {
  const [row] = await sql.query<Located>(`SELECT "saleId","pCodeRef","partitionKey","saleNo" FROM ${sql.table('sale_index')} WHERE "${by}" = :value`, { value })

  return row ? { ...row, saleNo: Number(row.saleNo) } : null
}

async function saleRow<T> (sql: SqlPort, sale: Located, columns: string): Promise<T | null> {
  const [row] = await sql.query<T>(`SELECT ${columns} FROM ${await partitionRouter.forKey(sql, 'sale', sale.partitionKey)} WHERE "saleNo" = :saleNo`, { saleNo: sale.saleNo })

  return row ?? null
}

const toIso = (ms: unknown): string => new Date(Number(ms)).toISOString()

export const sqlSaleRecords: SaleRecordsReader = {
  async saleIdByReference (tx, _store, reference) {
    return (await locate(partitionPort(tx), 'pCodeRef', reference))?.saleId ?? null
  },

  async taxHeader (tx, _store, saleId) {
    const sql = partitionPort(tx)
    const sale = await locate(sql, 'saleId', saleId)

    return sale ? await saleRow<SaleTaxHeaderRow>(sql, sale, '"taxEngineVersion","taxDeliveryTotal","taxDeliveryCode"') : null
  },

  async taxBreakdown (tx, _store, saleId) {
    const sql = partitionPort(tx)
    const sale = await locate(sql, 'saleId', saleId)

    if (!sale) return []

    return sql.query<SaleTaxBreakdownRow>(`SELECT "taxCode","tax" FROM ${await partitionRouter.forKey(sql, 'sale_tax', sale.partitionKey)}
      WHERE "saleNo" = :saleNo ORDER BY "taxCode","taxKind","rate"`, { saleNo: sale.saleNo })
  },

  async courtesyPerUnitTaxes (tx, _store, saleId) {
    const sql = partitionPort(tx)
    const sale = await locate(sql, 'saleId', saleId)

    if (!sale) return []

    return sql.query<SaleLineTaxRow>(`SELECT "taxCode","taxAmount" FROM ${await partitionRouter.forKey(sql, 'sale_line', sale.partitionKey)}
      WHERE "saleNo" = :saleNo AND "free" = 1 AND "taxKind" = 'PER_UNIT' AND "taxAmount" <> 0 ORDER BY "lineId"`, { saleNo: sale.saleNo })
  },

  async charges (tx, _store, saleId) {
    const sql = partitionPort(tx)
    const sale = await locate(sql, 'saleId', saleId)

    return sale ? await saleRow<SaleChargeRow>(sql, sale, '"netTotal","valueDelivery","tip"') : null
  },

  async concludedWithoutCollection (tx, store, from, to, limit) {
    const sql = partitionPort(tx)
    const start = Date.parse(`${from}T00:00:00Z`)
    const end = Date.parse(`${to}T00:00:00Z`)
    const max = Math.max(1, Math.trunc(limit))
    const rows: UnpaidSaleRow[] = []

    for (const sale of await partitionRouter.forRange(sql, 'sale', new Date(start), new Date(end))) {
      const page = await sql.query<Record<string, unknown>>(`SELECT s."saleId", s."pCodeRef" AS "reference", s."createdAtMs", s."netTotal", s."valueDelivery", s."tip",
          m."name" AS "paymentName", m."financialKind"
        FROM ${sale} s
        JOIN ${sql.table('sale_index')} i ON i."saleId" = s."saleId"
        JOIN ${sql.table('order_status_types')} st ON st."idStatus" = i."idStatus"
        LEFT JOIN ${sql.table('payment_methods')} m ON m."payId" = s."payId"
        WHERE s."channel" = 1 AND st."name" = 'CONCLUIDA' AND s."createdAtMs" >= :start AND s."createdAtMs" < :end
          AND NOT EXISTS (SELECT 1 FROM ${sql.table('sale_payments')} p WHERE p."idStore" = :store AND p."saleId" = s."saleId")
        ORDER BY s."createdAtMs", s."saleId" LIMIT ${max}`, { start, end, store })

      rows.push(...page.map(row => ({
        saleId: String(row.saleId), reference: String(row.reference), createdAt: toIso(row.createdAtMs), netTotal: row.netTotal,
        valueDelivery: row.valueDelivery, tip: row.tip, paymentName: (row.paymentName as string | null) ?? null, financialKind: (row.financialKind as string | null) ?? null
      })))
    }

    return rows.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.saleId.localeCompare(b.saleId)).slice(0, max)
  },

  async countInStatus (tx, _store, idStatus) {
    const [row] = await tx.query<{ n: number | string }>(
      `SELECT COUNT(*) AS "n" FROM ${tx.table('sale_index')} WHERE "idStatus"=:id OR "boardStatusId"=:id`, { id: idStatus })

    return Number(row?.n ?? 0)
  },

  async headerByReference (tx, _store, reference) {
    const sql = partitionPort(tx)
    const sale = await locate(sql, 'pCodeRef', reference)

    if (!sale) return null
    const row = await saleRow<Record<string, unknown>>(sql, sale, '"saleId","pCodeRef","netTotal","totalProductsPrice","shoppingCartRefCode"')

    return row
      ? {
          stPId: String(row.saleId), pCodeRef: String(row.pCodeRef), netTotal: row.netTotal as SaleHeaderRow['netTotal'],
          totalProductsPrice: row.totalProductsPrice as SaleHeaderRow['totalProductsPrice'], shoppingCartRefCode: String(row.shoppingCartRefCode)
        }
      : null
  },

  async soldLines (tx, _store, header, limit) {
    const sql = partitionPort(tx)
    const sale = await locate(sql, 'pCodeRef', header.pCodeRef)

    if (!sale) return []

    return sql.query<SoldLineRow>(`SELECT "lineId" AS "shoppingCartId", "lineId" AS "soldProductId", "productId" AS "catalogProductId",
        "name" AS "productName", "quantity" AS "soldQuantity"
      FROM ${await partitionRouter.forKey(sql, 'sale_line', sale.partitionKey)} WHERE "saleNo" = :saleNo ORDER BY "lineNo" LIMIT ${Math.max(1, Math.trunc(limit))}`,
    { saleNo: sale.saleNo })
  },

  async soldExtras (tx, _store, reference, soldProductIds, limit) {
    if (soldProductIds.length === 0) return []
    const sql = partitionPort(tx)
    const sale = await locate(sql, 'pCodeRef', reference)

    if (!sale) return []
    const [line, extra] = await Promise.all([partitionRouter.forKey(sql, 'sale_line', sale.partitionKey), partitionRouter.forKey(sql, 'sale_line_extra', sale.partitionKey)])

    return sql.query<SoldExtraRow>(`SELECT l."lineId" AS "soldProductId", e."extraId" AS "catalogExtraId", e."name" AS "extraName", e."quantity"
      FROM ${extra} e JOIN ${line} l ON l."lineNo" = e."lineNo"
      WHERE l."saleNo" = :saleNo AND l."lineId" IN (:ids) ORDER BY e."extraNo" LIMIT ${Math.max(1, Math.trunc(limit))}`,
    { saleNo: sale.saleNo, ids: [...soldProductIds] })
  }
}
