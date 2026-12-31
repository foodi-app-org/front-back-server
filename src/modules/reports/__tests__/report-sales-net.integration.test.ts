/** @jest-environment node */
/**
 * R3.06 / R3.07 / R3.08 on REAL report SQL (in-memory SQLite, same builders as
 * ReportDataService): refunds subtract in the period of their confirmedAt,
 * payment methods come from sale_payments, byDay groups in SQL with a fixed
 * offset (same result as the code path) and the tax drill-down per sale.
 */
import { ORIGINAL_MINOR_SQL } from '@modules/sales/infrastructure/repositories/sequelize-sales-facts.repository'
import { QueryTypes, Sequelize } from 'sequelize'

import { insertSales, saleHistorySchema } from '../../status_order/__tests__/support/sale-history-fixture'
import {
  civilDaySql,
  fixedUtcOffsetMinutes,
  groupSalesByCivilDay,
  reportSql,
  ReportSqlModels,
  SalesDayEventRow,
  toSalesByDayRow
} from '../infrastructure/data/report-data.helpers'

jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: jest.fn() }))

const T = 'tenant_reports_net'
/** Sales live in the light history (ADR-P10): every partition of the tenant is passed to the builders. */
let M: ReportSqlModels
const BOGOTA = 'America/Bogota'
// Bogotá civil months as stored ranges (orders) and ISO bounds (refunds/payments).
const SEP = { startAt: '2026-09-01 05:00:00.000 +00:00', endAt: '2026-10-01 05:00:00.000 +00:00', refundStart: '2026-09-01T05:00:00.000Z', refundEnd: '2026-10-01T05:00:00.000Z' }
const OCT = { startAt: '2026-10-01 05:00:00.000 +00:00', endAt: '2026-11-01 05:00:00.000 +00:00', refundStart: '2026-10-01T05:00:00.000Z', refundEnd: '2026-11-01T05:00:00.000Z' }
const NOV = { startAt: '2026-11-01 05:00:00.000 +00:00', endAt: '2026-12-01 05:00:00.000 +00:00', refundStart: '2026-11-01T05:00:00.000Z', refundEnd: '2026-12-01T05:00:00.000Z' }
const DEC = { startAt: '2026-12-01 05:00:00.000 +00:00', endAt: '2027-01-01 05:00:00.000 +00:00', refundStart: '2026-12-01T05:00:00.000Z', refundEnd: '2027-01-01T05:00:00.000Z' }
let db: Sequelize
const run = async <R = Record<string, unknown>>(sql: string, replacements: Record<string, unknown>): Promise<R[]> =>
  db.query(sql, { type: QueryTypes.SELECT, replacements }) as Promise<R[]>
const exec = (sql: string) => db.query(sql)
const minor = (v: unknown) => BigInt(String(v ?? 0))

beforeAll(async () => {
  db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
  await exec(`CREATE TABLE "${T}.orders_statuses_types" ("idStatus" TEXT PRIMARY KEY, "state" INTEGER)`)
  await exec(`CREATE TABLE "${T}.payment_methods" ("payId" TEXT PRIMARY KEY, "name" TEXT)`)
  await saleHistorySchema(db, T)
  await exec(`CREATE TABLE "${T}.sale_refunds" ("id" TEXT PRIMARY KEY, "idStore" TEXT, "saleId" TEXT, "status" TEXT,
    "amountMinor" INTEGER, "confirmedAt" TEXT, "paymentId" TEXT, "taxEngineVersion" INTEGER)`)
  await exec(`CREATE TABLE "${T}.sale_corrections" ("id" TEXT PRIMARY KEY, "refundId" TEXT, "kind" TEXT, "status" TEXT)`)
  await exec(`CREATE TABLE "${T}.sale_refund_items" ("id" TEXT PRIMARY KEY, "refundId" TEXT, "idStore" TEXT, "taxCode" TEXT,
    "taxRate" REAL, "taxBaseMinor" INTEGER, "taxAmountMinor" INTEGER)`)
  await exec(`CREATE TABLE "${T}.sale_refund_legs" ("refundId" TEXT, "originalPaymentId" TEXT)`)
  await exec(`CREATE TABLE "${T}.sale_payments" ("id" TEXT PRIMARY KEY, "saleId" TEXT, "payId" TEXT, "methodNameSnapshot" TEXT,
    "direction" TEXT, "status" TEXT, "settlementAmountMinor" INTEGER, "confirmedAt" TEXT, "amountAppliedMinor" INTEGER)`)

  await exec(`INSERT INTO "${T}.orders_statuses_types" VALUES ('done', 4), ('rejected', 5)`)
  await exec(`INSERT INTO "${T}.payment_methods" VALUES ('cash', 'Efectivo'), ('card', 'Tarjeta')`)
  await insertSales(db, T, [
    { id: 'sale-nov', ref: 'T-NOV', status: 'done', payId: 'cash', createdAt: '2026-11-20 15:00:00.000 +00:00', netTotal: 899, totalProductsPrice: 899 },
    { id: 'sale-night', ref: 'T-NIGHT', status: 'done', payId: 'cash', createdAt: '2026-12-01 04:30:00.000 +00:00', netTotal: 100000, totalProductsPrice: 100000 },
    { id: 'sale-rej', ref: 'T-REJ', status: 'rejected', payId: 'cash', createdAt: '2026-11-20 16:00:00.000 +00:00', netTotal: 5000, totalProductsPrice: 5000 }
  ])
  // The November sale is partly refunded on 2 December; a pending refund never counts.
  await exec(`INSERT INTO "${T}.sale_refunds" VALUES
    ('ref-1', 'store', 'sale-nov', 'COMPLETED', 30000, '2026-12-02T15:00:00.000Z', 'pay-r1', 1),
    ('ref-2', 'store', 'sale-nov', 'PENDING', 1000, NULL, NULL, 1)`)
  await exec(`INSERT INTO "${T}.sale_refund_items" VALUES ('it-1', 'ref-1', 'store', 'INC_8', 8, 27778, 2222)`)
  // 50/50 split on the night sale; a pending payment never counts.
  await exec(`INSERT INTO "${T}.sale_payments" VALUES
    ('pay-1', 'sale-nov', 'cash', 'Efectivo', 'COLLECTION', 'CONFIRMED', 89900, '2026-11-20T15:00:00.000Z', 89900),
    ('pay-2', 'sale-night', 'card', 'Tarjeta', 'COLLECTION', 'CONFIRMED', 5000000, '2026-12-01T04:30:00.000Z', 5000000),
    ('pay-3', 'sale-night', 'cash', 'Efectivo', 'COLLECTION', 'CONFIRMED', 5000000, '2026-12-01T04:30:00.000Z', 5000000),
    ('pay-r1', 'sale-nov', 'cash', 'Efectivo', 'REFUND', 'CONFIRMED', 30000, '2026-12-02T15:00:00.000Z', 30000),
    ('pay-x', 'sale-night', 'card', 'Tarjeta', 'COLLECTION', 'PENDING', 7777, '2026-12-03T15:00:00.000Z', 7777)`)
  // October (H2): cash sale of 10.020 rounded to 10.000; legacy card sale without sale_payments;
  // a voided sale whose collection was never refunded.
  await insertSales(db, T, [
    { id: 'sale-round', ref: 'T-ROUND', status: 'done', payId: 'cash', createdAt: '2026-10-10 15:00:00.000 +00:00', netTotal: 100.2, totalProductsPrice: 100.2 },
    { id: 'sale-legacy', ref: 'T-LEGACY', status: 'done', payId: 'card', createdAt: '2026-10-11 15:00:00.000 +00:00', netTotal: 250, totalProductsPrice: 250 },
    { id: 'sale-void', ref: 'T-VOID', status: 'rejected', payId: 'cash', createdAt: '2026-10-12 15:00:00.000 +00:00', netTotal: 400, totalProductsPrice: 400 }
  ])
  await exec(`INSERT INTO "${T}.sale_payments" VALUES
    ('pay-round', 'sale-round', 'cash', 'Efectivo', 'COLLECTION', 'CONFIRMED', 10000, '2026-10-10T15:00:00.000Z', 10020),
    ('pay-void', 'sale-void', 'cash', 'Efectivo', 'COLLECTION', 'CONFIRMED', 40000, '2026-10-12T15:00:00.000Z', 40000)`)
  // September (C3): header says cash, but it was paid and refunded by card.
  await insertSales(db, T, [{ id: 'sale-sep', ref: 'T-SEP', status: 'done', payId: 'cash', createdAt: '2026-09-10 15:00:00.000 +00:00', netTotal: 100, totalProductsPrice: 100 }])
  await exec(`INSERT INTO "${T}.sale_payments" VALUES
    ('pay-sep', 'sale-sep', 'card', 'Tarjeta', 'COLLECTION', 'CONFIRMED', 10000, '2026-09-10T15:00:00.000Z', 10000),
    ('pay-sep-r', 'sale-sep', 'card', 'Tarjeta', 'REFUND', 'CONFIRMED', 4000, '2026-09-12T15:00:00.000Z', 4000)`)
  await exec(`INSERT INTO "${T}.sale_refunds" VALUES ('ref-sep', 'store', 'sale-sep', 'COMPLETED', 4000, '2026-09-12T15:00:00.000Z', 'pay-sep-r', 1)`)
  await exec(`ALTER TABLE "${T}.sale_payments" ADD COLUMN "paymentKind" TEXT`)
  const { salePartitionKeys, salePartitionTables } = require('../../status_order/infrastructure/persistence/sale-history.views') as typeof import('../../status_order/infrastructure/persistence/sale-history.views')
  const port = { query: async (sql: string, params?: Record<string, unknown>) => await db.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} }) as never[], table: (name: string) => `"${T}.${name}"` }
  const parts = await salePartitionTables(port, await salePartitionKeys(port, { all: true }))

  M = { PRODUCT_MODEL: 'product_models', EXTRA_PRODUCT_MODEL: 'products_extras', ORDER_STATUS_TYPE_MODEL: 'orders_statuses_types', PAYMENT_METHOD_MODEL: 'payment_methods', parts, refundParts: parts }
  // Tax snapshot of the November sale (one row per code, kind and rate): 400 + 432,41 base, 32 + 34,59 tax.
  const [nov] = await run<{ partitionKey: string, saleNo: number }>(`SELECT "partitionKey", "saleNo" FROM "${T}.sale_index" WHERE "saleId" = 'sale-nov'`, {})
  const tax = parts.find(p => p.key === nov.partitionKey)!.tax

  await exec(`INSERT INTO ${tax} ("saleNo","taxCode","taxKind","rate","base","tax","lineCount") VALUES (${nov.saleNo}, 'INC_8', 'PERCENT', 8, 832.41, 66.59, 2)`)
})

afterAll(async () => { await db.close() })

const byDaySql = async (range: typeof NOV) => {
  const offset = fixedUtcOffsetMinutes(BOGOTA, range.refundStart, range.refundEnd)

  expect(offset).toBe(-300)
  const rows = await run<SalesDayEventRow & { at: string }>(
    reportSql.salesByDay(T, M, ORIGINAL_MINOR_SQL, c => civilDaySql(c, 'sqlite', offset as number)), { concluded: 4, ...range })

  return rows.map(r => toSalesByDayRow(r.at, minor(r.orders), minor(r.saleMinor), minor(r.refundMinor)))
}
const byDayCode = async (range: typeof NOV) =>
  groupSalesByCivilDay(await run<SalesDayEventRow>(reportSql.salesByDay(T, M, ORIGINAL_MINOR_SQL), { concluded: 4, ...range }), BOGOTA)

describe('sales.byDay (R3.06 + R3.08)', () => {
  it('November: sales by Bogotá civil day (23:30 sale stays on 30-nov); the December refund is not here', async () => {
    const expected = [
      { day: '2026-11-20', orders: 1, refunds: 0, total: 899 },
      { day: '2026-11-30', orders: 1, refunds: 0, total: 100000 }
    ]

    expect(await byDaySql(NOV)).toEqual(expected)
    expect(await byDayCode(NOV)).toEqual(expected)
  })

  it('December: the refund of a November sale subtracts on its confirmation day', async () => {
    const expected = [{ day: '2026-12-02', orders: 0, refunds: 300, total: -300 }]

    expect(await byDaySql(DEC)).toEqual(expected)
    expect(await byDayCode(DEC)).toEqual(expected)
  })

  it('Σ byDay over both months = sales − refunds (net of sales.summary)', async () => {
    const all = [...await byDaySql(NOV), ...await byDaySql(DEC)]

    expect(all.reduce((sum, r) => sum + Math.round(r.total * 100), 0)).toBe(89900 + 10000000 - 30000)
  })

  it('fixed offset only for zones without DST over the range', () => {
    expect(fixedUtcOffsetMinutes('America/New_York', '2026-01-01T05:00:00.000Z', '2027-01-01T05:00:00.000Z')).toBeNull()
    expect(fixedUtcOffsetMinutes('America/New_York', '2026-07-01T04:00:00.000Z', '2026-07-08T04:00:00.000Z')).toBe(-240)
    expect(civilDaySql('o."createdAt"', 'postgres', -300)).toContain('-300 * INTERVAL \'1 minute\'')
  })
})

describe('sales.detail refunds (R3.06)', () => {
  it('December lists the November sale refund with the method it was paid back through', async () => {
    expect(await run(reportSql.salesDetailRefunds(T, M), { concluded: 4, ...DEC })).toEqual([
      { code: 'T-NOV', date: '2026-12-02T15:00:00.000Z', refundMinor: 30000, correction: 0, paymentMethod: 'Efectivo', channel: 0 }
    ])
    expect(await run(reportSql.salesDetailRefunds(T, M), { concluded: 4, ...NOV })).toEqual([])
  })

  it('the payment filter uses the refund method, not the sale header', async () => {
    const filtered = (paymentIds: string[]) =>
      run(reportSql.salesDetailRefunds(T, M, true), { concluded: 4, ...SEP, paymentIds })

    expect(await filtered(['card'])).toEqual([
      { code: 'T-SEP', date: '2026-09-12T15:00:00.000Z', refundMinor: 4000, correction: 0, paymentMethod: 'Tarjeta', channel: 0 }
    ])
    expect(await filtered(['cash'])).toEqual([])
  })
})

describe('sales.byPaymentMethod from sale_payments (R3.07)', () => {
  const sorted = async (range: typeof NOV) =>
    (await run<Record<string, unknown>>(reportSql.salesByPaymentMethod(T, M, ORIGINAL_MINOR_SQL), { concluded: 4, ...range }))
      .sort((a, b) => String(a.paymentMethod).localeCompare(String(b.paymentMethod)))

  it('a 50/50 split is attributed to both methods once; pending payments never count', async () => {
    expect(await sorted(NOV)).toEqual([
      { paymentMethod: 'Efectivo', orders: 2, collectedMinor: 89900 + 5000000, refundedMinor: 0, roundingMinor: 0 },
      { paymentMethod: 'Tarjeta', orders: 1, collectedMinor: 5000000, refundedMinor: 0, roundingMinor: 0 }
    ])
  })

  it('the refund is netted from its method in the month it is confirmed', async () => {
    expect(await sorted(DEC)).toEqual([{ paymentMethod: 'Efectivo', orders: 0, collectedMinor: 0, refundedMinor: 30000, roundingMinor: 0 }])
  })

  it('applied amount with cash rounding apart; legacy sale by header; voided sale out', async () => {
    expect(await sorted(OCT)).toEqual([
      { paymentMethod: 'Efectivo', orders: 1, collectedMinor: 10020, refundedMinor: 0, roundingMinor: -20 },
      { paymentMethod: 'Tarjeta', orders: 1, collectedMinor: 25000, refundedMinor: 0, roundingMinor: 0 }
    ])
  })
})

describe('financial.taxesDetail drill-down (R3.08)', () => {
  it('one row per sale and rate (lines summed), refunds by confirmation with their payment', async () => {
    const q = { idStore: 'store', concluded: 4 }
    const sales = await run<Record<string, unknown>>(reportSql.taxDetailSales(T, M), { ...q, ...NOV })

    expect(sales).toHaveLength(1)
    expect(sales[0]).toMatchObject({ saleId: 'sale-nov', code: 'T-NOV', taxCode: 'INC_8', rate: 8 })
    expect(Math.round(Number(sales[0].base) * 100)).toBe(83241)
    expect(Math.round(Number(sales[0].tax) * 100)).toBe(6659)
    expect(await run(reportSql.taxDetailRefunds(T, M), { ...q, ...DEC })).toEqual([
      { saleId: 'sale-nov', paymentId: 'pay-r1', code: 'T-NOV', date: '2026-12-02T15:00:00.000Z', taxCode: 'INC_8', rate: 8, baseMinor: 27778, taxMinor: 2222 }
    ])
    const filtered = 'AND @."taxCode" IN (:codes)'

    expect(await run(reportSql.taxDetailSales(T, M, filtered), { ...q, ...NOV, codes: ['IVA_19'] })).toEqual([])
    expect(await run(reportSql.taxDetailRefunds(T, M, filtered), { ...q, ...DEC, codes: ['INC_8'] })).toHaveLength(1)
  })

  it('H7: la devolución de una venta anulada (RECHAZADA) no entra al detalle fiscal', async () => {
    await exec(`INSERT INTO "${T}.sale_refunds" VALUES ('ref-rej', 'store', 'sale-rej', 'COMPLETED', 11900000, '2026-12-03T15:00:00.000Z', 'pay-rej-r', 1)`)
    await exec(`INSERT INTO "${T}.sale_refund_items" VALUES ('it-rej', 'ref-rej', 'store', 'IVA_19', 19, 10000000, 1900000)`)
    try {
      const rows = await run<Record<string, unknown>>(reportSql.taxDetailRefunds(T, M), { idStore: 'store', concluded: 4, ...DEC })

      expect(rows.map(r => [r.saleId, r.taxCode, r.taxMinor])).toEqual([['sale-nov', 'INC_8', 2222]])
    } finally {
      await exec(`DELETE FROM "${T}.sale_refund_items" WHERE "id"='it-rej'`)
      await exec(`DELETE FROM "${T}.sale_refunds" WHERE "id"='ref-rej'`)
    }
  })
})
