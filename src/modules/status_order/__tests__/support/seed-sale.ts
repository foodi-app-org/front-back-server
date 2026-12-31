import { randomUUID } from 'node:crypto'

import { SALE_INDEX_AMOUNT_COLUMNS, saleIndexAmountSql } from '../../infrastructure/persistence/sale-index-amounts'

/**
 * Seeds a sale straight into the light history (ADR-P10) for tests that need existing sales
 * without going through RegisterSaleUseCase: header in its partition + sale_index row (+ optional
 * lines and extras). Requires the sandbox's tenant migrations (registry, sale_index).
 * Load lazily (require) after createTenantSandbox, like any data-layer module.
 */
export interface SeedLine { productId: string, categoryId?: string | null, name?: string, code?: string, unitPrice?: number | string, quantity?: number, free?: boolean,
  taxCode?: string | null, taxKind?: string | null, taxRate?: number | null, taxBase?: number | string | null, taxAmount?: number | string | null,
  extras?: Array<{ extraId: string, name?: string, unitPrice?: number | string, quantity?: number }> }

export interface SeedSale {
  pCodeRef: string
  idStatus: string
  saleId?: string
  cartRef?: string
  createdAt?: Date
  boardStatusId?: string | null
  channel?: number
  clientId?: string | null
  payId?: string | null
  tableId?: string | null
  totalProductsPrice?: number | string
  netTotal?: number | string | null
  discountAmount?: number | string | null
  valueDelivery?: number | string
  tip?: number | string
  taxEngineVersion?: number | null
  taxIncludedTotal?: number | string | null
  taxAddedTotal?: number | string | null
  lines?: SeedLine[]
}

export async function seedSale (idStore: string, sale: SeedSale): Promise<{ saleId: string, saleNo: number, lineIds: string[] }> {
  const connect = (require('@shared/infrastructure/db/sequelize/sequelize.connect') as typeof import('@shared/infrastructure/db/sequelize/sequelize.connect')).default
  const { sequelizeSqlPort } = require('@shared/infrastructure/persistence/partitioning') as typeof import('@shared/infrastructure/persistence/partitioning')
  const { partitionRouter } = require('@modules/partitioning/main/partition-catalog') as typeof import('@modules/partitioning/main/partition-catalog')
  const { SALE_HISTORY_GROUP } = require('../../infrastructure/persistence/sale-history.partitions') as typeof import('../../infrastructure/persistence/sale-history.partitions')
  const at = (sale.createdAt ?? new Date()).getTime()
  const saleId = sale.saleId ?? randomUUID()

  return connect().transaction(async transaction => {
    const sql = sequelizeSqlPort(idStore, transaction)
    const t = await partitionRouter.forWrite(sql, SALE_HISTORY_GROUP, new Date(at))

    await sql.exec(`INSERT INTO ${t.sale} ("saleId","pCodeRef","shoppingCartRefCode","clientId","createdAtMs","channel","payId","tableId","totalProductsPrice",
        "discountAmount","netTotal","valueDelivery","tip","taxEngineVersion","taxIncludedTotal","taxAddedTotal")
      VALUES (:saleId,:ref,:cart,:client,:at,:channel,:payId,:tableId,:gross,:discount,:net,:delivery,:tip,:engine,:included,:added)`, {
      saleId, ref: sale.pCodeRef, cart: sale.cartRef ?? `C-${sale.pCodeRef}`, client: sale.clientId ?? null, at, channel: sale.channel ?? 0,
      payId: sale.payId ?? null, tableId: sale.tableId ?? null, gross: sale.totalProductsPrice ?? 0, discount: sale.discountAmount ?? null,
      net: sale.netTotal === undefined ? (sale.totalProductsPrice ?? 0) : sale.netTotal, delivery: sale.valueDelivery ?? 0, tip: sale.tip ?? 0,
      engine: sale.taxEngineVersion ?? null, included: sale.taxIncludedTotal ?? null, added: sale.taxAddedTotal ?? null
    })
    const [{ saleNo }] = await sql.query<{ saleNo: number }>(`SELECT "saleNo" FROM ${t.sale} WHERE "saleId" = :saleId`, { saleId })
    // Same contract as the writer: the amounts come from the header just written (sale-index-amounts.ts).
    const amounts = saleIndexAmountSql('o')

    await sql.exec(`INSERT INTO ${sql.table('sale_index')} ("saleId","pCodeRef","partitionKey","saleNo","createdAtMs","channel","tableId","netTotal","idStatus","boardStatusId","pSState","updatedAtMs",${SALE_INDEX_AMOUNT_COLUMNS.map(c => `"${c}"`).join(',')})
      SELECT :saleId,:ref,:key,:saleNo,:at,:channel,:tableId,:net,:status,:board,'1',:at,${SALE_INDEX_AMOUNT_COLUMNS.map(c => amounts[c]).join(',')}
      FROM ${t.sale} o WHERE o."saleNo" = :saleNo`, {
      saleId, ref: sale.pCodeRef, key: t.partitionKey, saleNo, at, channel: sale.channel ?? 0, tableId: sale.tableId ?? null,
      net: sale.netTotal === undefined ? (sale.totalProductsPrice ?? 0) : sale.netTotal, status: sale.idStatus, board: sale.boardStatusId ?? null
    })
    const lineIds: string[] = []

    for (const line of sale.lines ?? []) {
      const lineId = randomUUID()

      await sql.exec(`INSERT INTO ${t.sale_line} ("saleNo","lineId","productId","categoryId","name","code","unitPrice","catalogPrice","quantity","free","taxCode","taxKind","taxRate","taxBase","taxAmount")
        VALUES (:saleNo,:lineId,:productId,:categoryId,:name,:code,:price,:price,:qty,:free,:taxCode,:taxKind,:taxRate,:taxBase,:taxAmount)`, {
        saleNo, lineId, productId: line.productId, categoryId: line.categoryId ?? null, name: line.name ?? line.productId, code: line.code ?? line.productId, price: line.unitPrice ?? 0,
        qty: line.quantity ?? 1, free: line.free ? 1 : 0, taxCode: line.taxCode ?? null, taxKind: line.taxKind ?? null, taxRate: line.taxRate ?? null,
        taxBase: line.taxBase ?? null, taxAmount: line.taxAmount ?? null
      })
      const [{ lineNo }] = await sql.query<{ lineNo: number }>(`SELECT "lineNo" FROM ${t.sale_line} WHERE "lineId" = :lineId`, { lineId })

      for (const extra of line.extras ?? []) {
        await sql.exec(`INSERT INTO ${t.sale_line_extra} ("lineNo","extraId","name","unitPrice","quantity") VALUES (:lineNo,:extraId,:name,:price,:qty)`,
          { lineNo, extraId: extra.extraId, name: extra.name ?? extra.extraId, price: extra.unitPrice ?? 0, qty: extra.quantity ?? 1 })
      }
      lineIds.push(lineId)
    }

    return { saleId, saleNo: Number(saleNo), lineIds }
  })
}

/** Rows of sale_index (status, date, reference) for assertions. */
export async function saleIndexRows (idStore: string, where = '1=1', params: Record<string, unknown> = {}): Promise<Array<Record<string, unknown>>> {
  const { sequelizeSqlPort } = require('@shared/infrastructure/persistence/partitioning') as typeof import('@shared/infrastructure/persistence/partitioning')
  const sql = sequelizeSqlPort(idStore)

  return sql.query(`SELECT * FROM ${sql.table('sale_index')} WHERE ${where}`, params)
}

/** Physical table (unquoted, "<tenant>.<logical>_p_<period>") holding a sale's rows of `logical`, by its sale_index entry. */
export async function salePartitionOf (tenant: string, pCodeRef: string, logical = 'sale'): Promise<string> {
  const connect = (require('@shared/infrastructure/db/sequelize/sequelize.connect') as typeof import('@shared/infrastructure/db/sequelize/sequelize.connect')).default
  const { partitionSuffix } = require('@shared/domain/partitioning/partition-key') as typeof import('@shared/domain/partitioning/partition-key')
  const [row] = await connect().query(`SELECT "partitionKey" FROM "${tenant}.sale_index" WHERE "pCodeRef" = :ref`, { type: 'SELECT' as never, replacements: { ref: pCodeRef } }) as unknown as Array<{ partitionKey: string }>

  if (!row) throw new Error(`Venta ${pCodeRef} sin entrada en sale_index`)

  return `${tenant}.${logical}_p_${partitionSuffix(row.partitionKey)}`
}
