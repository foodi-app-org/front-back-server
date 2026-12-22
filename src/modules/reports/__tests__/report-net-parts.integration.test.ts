/** @jest-environment node */
/**
 * Reparto del neto de cada línea entre producto y complementos (SQL real, SQLite en memoria): "Ventas por producto"
 * suma la venta neta y el margen por producto suma la mercancía del libro (4135 + 4175), al centavo.
 */
import { QueryTypes, Sequelize } from 'sequelize'

import { insertSales, saleHistorySchema } from '../../status_order/__tests__/support/sale-history-fixture'
import { reportSql, type ReportSqlModels } from '../infrastructure/data/report-data.helpers'

const T = 'tenant_net_parts'
const month = (from: string, to: string) => ({
  concluded: 4, startAt: `${from} 05:00:00.000 +00:00`, endAt: `${to} 05:00:00.000 +00:00`, refundStart: `${from}T05:00:00.000Z`, refundEnd: `${to}T05:00:00.000Z`
})
const NOV = month('2026-11-01', '2026-12-01')
const DEC = month('2026-12-01', '2027-01-01')
let db: Sequelize
let M: ReportSqlModels
const run = async (sql: string, replacements: Record<string, unknown>) => await db.query(sql, { type: QueryTypes.SELECT, replacements }) as Array<Record<string, unknown>>
/** { nombre: [unidades, total] } de las filas de producto y de complemento, y la suma en centavos. */
const read = async (base: 'salesByProductBase' | 'marginRevenueBase', extras: 'salesByProductExtras' | 'marginRevenueExtras', period: Record<string, unknown>) => {
  const rows = [...await run(reportSql[base](T, M), period), ...await run(reportSql[extras](T, M), period)]

  return {
    rows: Object.fromEntries(rows.map(row => [row.product, [Number(row.units), Number(row.total)]])),
    cents: rows.reduce((sum, row) => sum + Math.round(Number(row.total) * 100), 0)
  }
}
const net = async (period: Record<string, unknown>) => await read('salesByProductBase', 'salesByProductExtras', period)
const margin = async (period: Record<string, unknown>) => await read('marginRevenueBase', 'marginRevenueExtras', period)

beforeAll(async () => {
  db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
  await db.query(`CREATE TABLE "${T}.orders_statuses_types" ("idStatus" TEXT PRIMARY KEY, "state" INTEGER)`)
  await db.query(`INSERT INTO "${T}.orders_statuses_types" VALUES ('done', 4), ('open', 1)`)
  await saleHistorySchema(db, T)
  await db.query(`CREATE TABLE "${T}.sale_refunds" ("id" TEXT PRIMARY KEY, "saleId" TEXT, "status" TEXT, "confirmedAt" TEXT)`)
  await db.query(`CREATE TABLE "${T}.sale_refund_items" ("id" TEXT PRIMARY KEY, "refundId" TEXT, "shoppingCartId" TEXT, "quantity" INTEGER, "amountMinor" INTEGER, "taxBaseMinor" INTEGER)`)
  await insertSales(db, T, [
    // Con snapshot fiscal: 20.000 + queso 5.000, INC 8 % incluido → base 23.148,15 e impuesto 1.851,85.
    { id: 'taxed', status: 'done', createdAt: '2026-11-10 15:00:00.000 +00:00', netTotal: 25000,
      lines: [{ lineId: 'l-burger', productId: 'burger', name: 'Hamburguesa', unitPrice: 20000, quantity: 1, extras: [{ name: 'Queso', unitPrice: 5000 }] }] },
    // Sin snapshot y con descuento: bruto 200 (tres de 50 y un complemento de 50), neto 100. La cortesía y su complemento valen 0.
    { id: 'plain', status: 'done', createdAt: '2026-11-11 15:00:00.000 +00:00', netTotal: 100, totalProductsPrice: 200, discountAmount: 100,
      lines: [
        { lineId: 'l-a', productId: 'a', name: 'A', unitPrice: 50 },
        { lineId: 'l-free', productId: 'gift', name: 'Cortesía', unitPrice: 900, extras: [{ name: 'Extra cortesía', unitPrice: 100 }] },
        { lineId: 'l-b', productId: 'b', name: 'B', unitPrice: 50 },
        { lineId: 'l-c', productId: 'c', name: 'C', unitPrice: 50, extras: [{ name: 'Salsa', unitPrice: 50 }] }
      ] },
    // Residuo: tres líneas iguales con neto 100,00 no dan 33,33 × 3.
    { id: 'thirds', status: 'done', createdAt: '2026-12-10 15:00:00.000 +00:00', netTotal: 100, totalProductsPrice: 150, discountAmount: 50,
      lines: ['X', 'Y', 'Z'].map(name => ({ lineId: `l-${name}`, productId: name, name, unitPrice: 50 })) },
    { id: 'open', status: 'open', createdAt: '2026-12-11 15:00:00.000 +00:00', netTotal: 777, lines: [{ lineId: 'l-open', productId: 'open', name: 'Sin cerrar', unitPrice: 777 }] }
  ])
  const { salePartitionKeys, salePartitionTables } = require('../../status_order/infrastructure/persistence/sale-history.views') as typeof import('../../status_order/infrastructure/persistence/sale-history.views')
  const port = { query: async (sql: string, params?: Record<string, unknown>) => await run(sql, params ?? {}) as never[], table: (name: string) => `"${T}.${name}"` }
  const parts = await salePartitionTables(port, await salePartitionKeys(port, { all: true }))

  for (const { line } of parts) {
    await db.query(`UPDATE ${line} SET "taxBase" = 23148.15, "taxAmount" = 1851.85, "taxIncluded" = 1 WHERE "lineId" = 'l-burger'`)
    await db.query(`UPDATE ${line} SET "free" = 1 WHERE "lineId" = 'l-free'`)
  }
  // En diciembre se devuelven la hamburguesa (con su base) y C (sin snapshot: vale el importe).
  await db.query(`INSERT INTO "${T}.sale_refunds" VALUES ('r1','taxed','COMPLETED','2026-12-02T15:00:00.000Z'), ('r2','plain','COMPLETED','2026-12-03T15:00:00.000Z'), ('r3','plain','PENDING_EXTERNAL',NULL)`)
  await db.query(`INSERT INTO "${T}.sale_refund_items" VALUES ('i1','r1','l-burger',1,2500000,2314815), ('i2','r2','l-c',1,5000,NULL), ('i3','r3','l-a',1,2500,NULL)`)
  M = { PRODUCT_MODEL: 'product_models', EXTRA_PRODUCT_MODEL: 'products_extras', ORDER_STATUS_TYPE_MODEL: 'orders_statuses_types', PAYMENT_METHOD_MODEL: 'payment_methods', parts, refundParts: parts }
})
afterAll(async () => { await db.close() })

it('ventas por producto: neto cobrado repartido entre producto y complementos; la cortesía vale 0', async () => {
  const { rows, cents } = await net(NOV)

  expect(rows).toEqual({
    Hamburguesa: [1, 20000], Queso: [1, 5000], A: [1, 25], B: [1, 25], C: [1, 25], Salsa: [1, 25], Cortesía: [1, 0], 'Extra cortesía': [1, 0]
  })
  expect(cents).toBe(2_510_000)
})

it('margen: la base sin impuesto se reparte una sola vez; sin snapshot vale el neto con descuento', async () => {
  const { rows, cents } = await margin(NOV)

  expect(rows).toMatchObject({ Hamburguesa: [1, 18518.52], Queso: [1, 4629.63], A: [1, 25], C: [1, 25], Salsa: [1, 25] })
  expect(cents).toBe(2_314_815 + 10_000)
})

it('periodo con solo la devolución de ventas anteriores: resta base (margen) o importe (ventas), y el residuo no se pierde', async () => {
  const sold = await net(DEC)

  expect(sold.rows).toEqual({ Hamburguesa: [-1, -20000], Queso: [-1, -5000], C: [-1, -25], Salsa: [-1, -25], X: [1, 33.33], Y: [1, 33.34], Z: [1, 33.33] })
  expect(sold.cents).toBe(10_000 - 2_500_000 - 5_000)
  const cost = await margin(DEC)

  expect(cost.rows).toMatchObject({ Hamburguesa: [-1, -18518.52], Queso: [-1, -4629.63], C: [-1, -25], Salsa: [-1, -25] })
  expect(cost.cents).toBe(10_000 - 2_314_815 - 5_000)
})
