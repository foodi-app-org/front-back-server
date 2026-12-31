import type { SqlPort } from '@shared/infrastructure/persistence/partitioning'
import { QueryTypes, type Sequelize } from 'sequelize'

/**
 * Light-history fixture (ADR-P10) for rewards tests that run on their own in-memory SQLite and
 * tenant schema: creates the partition registry and sale_index, and writes sales the way the
 * register-sale path does (header in its partition, one line per sale, row in sale_index).
 */
export interface FixtureSale {
  id: string
  ref?: string
  status: string
  /** Stored instant, e.g. '2026-12-02 05:00:00.000 +00:00'. */
  createdAt: string
  netTotal: number
  totalProductsPrice?: number
  discountAmount?: number
  /** Units sold on one line; 0 = a sale without lines. Ignored when `lines` is given. */
  units?: number
  taxEngineVersion?: number | null
  lines?: Array<{
    quantity?: number
    unitPrice?: number
    taxSource?: string | null
    taxCode?: string | null
    /** Line id (refund items point at it); default `line-<sale>-<n>`. */
    lineId?: string
    name?: string
    productId?: string
    extras?: Array<{ name: string, unitPrice: number, quantity?: number }>
  }>
  payId?: string | null
  channel?: number
}

const port = (db: Sequelize, schema: string): SqlPort => ({
  dialect: 'sqlite',
  query: async (sql, params) => await db.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} }) as never,
  exec: async (sql, params) => { await db.query(sql, { replacements: params ?? {} }) },
  table: name => `"${schema}.${name}"`
})
const instant = (stored: string): Date => new Date(stored.replace(' ', 'T').replace(' +00:00', 'Z'))

export async function saleHistorySchema (db: Sequelize, schema: string): Promise<void> {
  const qi = db.getQueryInterface()

  await (require('@modules/partitioning/infrastructure/db/sequelize/migrations/ddl/20261207180000-partition-registry') as typeof import('@modules/partitioning/infrastructure/db/sequelize/migrations/ddl/20261207180000-partition-registry')).up(qi, schema)
  await (require('@modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261208090000-sale-index') as typeof import('@modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261208090000-sale-index')).up(qi, schema)
}

export async function insertSales (db: Sequelize, schema: string, sales: FixtureSale[]): Promise<void> {
  const { partitionRouter } = require('@modules/partitioning/main/partition-catalog') as typeof import('@modules/partitioning/main/partition-catalog')
  const { SALE_HISTORY_GROUP } = require('@modules/status_order/infrastructure/persistence/sale-history.partitions') as typeof import('@modules/status_order/infrastructure/persistence/sale-history.partitions')
  const sql = port(db, schema)

  for (const sale of sales) {
    const at = instant(sale.createdAt)
    const t = await partitionRouter.forWrite(sql, SALE_HISTORY_GROUP, at)
    const gross = sale.totalProductsPrice ?? sale.netTotal

    await sql.exec(`INSERT INTO ${t.sale} ("saleId","pCodeRef","shoppingCartRefCode","createdAtMs","channel","payId","totalProductsPrice","discountAmount","netTotal","valueDelivery","tip","taxEngineVersion")
      VALUES (:id,:ref,:cart,:at,:channel,:payId,:gross,:discount,:net,0,0,:engine)`,
    { id: sale.id, ref: sale.ref ?? sale.id, cart: `cart-${sale.id}`, at: at.getTime(), channel: sale.channel ?? 0, payId: sale.payId ?? null, gross, discount: sale.discountAmount ?? 0, net: sale.netTotal, engine: sale.taxEngineVersion ?? null })
    const [{ saleNo }] = await sql.query<{ saleNo: number }>(`SELECT "saleNo" FROM ${t.sale} WHERE "saleId" = :id`, { id: sale.id })

    await sql.exec(`INSERT INTO ${sql.table('sale_index')} ("saleId","pCodeRef","partitionKey","saleNo","createdAtMs","channel","netTotal","idStatus","pSState","updatedAtMs")
      VALUES (:id,:ref,:key,:saleNo,:at,:channel,:net,:status,'1',:at)`,
    { id: sale.id, ref: sale.ref ?? sale.id, key: t.partitionKey, saleNo, at: at.getTime(), channel: sale.channel ?? 0, net: sale.netTotal, status: sale.status })
    const units = sale.units ?? 1
    const lines = sale.lines ?? (units > 0 ? [{ quantity: units, unitPrice: gross / units }] : [])

    for (const [i, line] of lines.entries()) {
      await sql.exec(`INSERT INTO ${t.sale_line} ("saleNo","lineId","productId","name","code","unitPrice","catalogPrice","quantity","free","taxSource","taxCode")
        VALUES (:saleNo,:lineId,:productId,:name,'p',:price,:price,:quantity,0,:taxSource,:taxCode)`, {
        saleNo, lineId: line.lineId ?? `line-${sale.id}-${i}`, productId: line.productId ?? 'p', name: line.name ?? 'p',
        price: line.unitPrice ?? 0, quantity: line.quantity ?? 1, taxSource: line.taxSource ?? null, taxCode: line.taxCode ?? null
      })
      if (line.extras?.length) {
        const [{ lineNo }] = await sql.query<{ lineNo: number }>(`SELECT "lineNo" FROM ${t.sale_line} WHERE "lineId" = :lineId`, { lineId: line.lineId ?? `line-${sale.id}-${i}` })

        for (const [n, extra] of line.extras.entries()) {
          await sql.exec(`INSERT INTO ${t.sale_line_extra} ("lineNo","extraId","name","unitPrice","quantity") VALUES (:lineNo,:extraId,:name,:price,:quantity)`,
            { lineNo, extraId: `extra-${sale.id}-${i}-${n}`, name: extra.name, price: extra.unitPrice, quantity: extra.quantity ?? 1 })
        }
      }
    }
  }
}
