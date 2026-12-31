/** @jest-environment node */
import { Sequelize } from 'sequelize'

import { insertSales, saleHistorySchema } from '../../status_order/__tests__/support/sale-history-fixture'
import { runTaxDiagnostics } from './tax-diagnostics'
import { queryTaxReportUnclassified } from './tax-report.query'

/**
 * D-13 (RT-03-04): las líneas NO_GRAVADO sin clasificar (taxSource UNCLASSIFIED) se separan del no
 * gravado legal en el reporte fiscal y se cuentan en el diagnóstico. Ventas viejas (null) no cuentan.
 */
const T = 'tenant_unc'
const S = 'store1'
let db: Sequelize

beforeAll(async () => {
  db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
  for (const sql of [
    `CREATE TABLE "${T}.orders_statuses_types" ("idStatus" TEXT PRIMARY KEY, "state" INTEGER)`,
    `CREATE TABLE "${T}.orders_statuses" ("stPId" TEXT, "idStore" TEXT, "pCodeRef" TEXT, "idStatus" TEXT, "createdAt" TEXT, "taxEngineVersion" INTEGER)`,
    `CREATE TABLE "${T}.product_models_sold" ("pId" TEXT, "pCodeRef" TEXT, "taxCode" TEXT, "taxKind" TEXT, "taxBase" REAL, "taxAmount" REAL, "taxSource" TEXT)`,
    `INSERT INTO "${T}.orders_statuses_types" VALUES ('ok', 4), ('void', 5)`,
    // S1: una línea sin clasificar 11.900 + un NO_GRAVADO legal 5.000. S2: dos sin clasificar 1.000,10 + 2.000,20.
    // S3 anulada, S4 fuera del periodo, S5 venta vieja (taxSource null), S6 de otra tienda.
    `INSERT INTO "${T}.orders_statuses" VALUES
      ('s1','${S}','R1','ok','2026-11-10 15:00:00',1), ('s2','${S}','R2','ok','2026-11-11 15:00:00',1),
      ('s3','${S}','R3','void','2026-11-12 15:00:00',1), ('s4','${S}','R4','ok','2026-12-05 15:00:00',1),
      ('s5','${S}','R5','ok','2026-11-13 15:00:00',1), ('s6','other','R6','ok','2026-11-13 15:00:00',1)`,
    `INSERT INTO "${T}.product_models_sold" VALUES
      ('a','R1','NO_GRAVADO','PERCENT',11900,0,'UNCLASSIFIED'), ('b','R1','NO_GRAVADO','PERCENT',5000,0,'PRODUCT'),
      ('c','R2','NO_GRAVADO','PERCENT',1000.10,0,'UNCLASSIFIED'), ('d','R2','NO_GRAVADO','PERCENT',2000.20,0,'UNCLASSIFIED'),
      ('e','R3','NO_GRAVADO','PERCENT',7000,0,'UNCLASSIFIED'), ('f','R4','NO_GRAVADO','PERCENT',8000,0,'UNCLASSIFIED'),
      ('g','R5','NO_GRAVADO','PERCENT',9000,0,NULL), ('h','R6','NO_GRAVADO','PERCENT',6000,0,'UNCLASSIFIED')`
  ]) await db.query(sql)
  // The diagnostic reads the light history (ADR-P10); the report test above keeps its explicit former tables.
  await saleHistorySchema(db, T)
  const at = (day: number, month = 11) => `2026-${month}-${String(day).padStart(2, '0')} 15:00:00.000 +00:00`
  const unclassified = { taxSource: 'UNCLASSIFIED', taxCode: 'NO_GRAVADO' }

  await insertSales(db, T, [
    { id: 's1', ref: 'R1', status: 'ok', createdAt: at(10), netTotal: 16900, taxEngineVersion: 1, lines: [unclassified, { taxSource: 'PRODUCT', taxCode: 'NO_GRAVADO' }] },
    { id: 's2', ref: 'R2', status: 'ok', createdAt: at(11), netTotal: 3000.3, taxEngineVersion: 1, lines: [unclassified, unclassified] },
    { id: 's3', ref: 'R3', status: 'void', createdAt: at(12), netTotal: 7000, taxEngineVersion: 1, lines: [unclassified] },
    { id: 's4', ref: 'R4', status: 'ok', createdAt: at(5, 12), netTotal: 8000, taxEngineVersion: 1, lines: [unclassified] },
    { id: 's5', ref: 'R5', status: 'ok', createdAt: at(13), netTotal: 9000, taxEngineVersion: 1, lines: [{ taxSource: null }] }
  ])
})

afterAll(async () => { await db.close() })

const tables = { STATUS_ORDER_MODEL: 'orders_statuses', ORDER_STATUS_TYPE_MODEL: 'orders_statuses_types', SALE_TAX_LINE_MODEL: 'sale_tax_lines', SALE_REFUNDS_MODEL: 'sale_refunds', SALE_REFUND_ITEMS_MODEL: 'sale_refund_items', PRODUCT_SOLD_MODEL: 'product_models_sold' }

describe('D-13 reporte fiscal: fila "Sin clasificar"', () => {
  it('suma solo las líneas UNCLASSIFIED de ventas concluidas del periodo y la tienda: base 14.900,30 en 3 líneas / 2 ventas', async () => {
    expect(await queryTaxReportUnclassified(db, T, S, '2026-11-01', '2026-11-30', tables))
      .toEqual({ label: 'Sin clasificar', base: 14900.3, lineCount: 3, saleCount: 2 })
  })
  it('periodo sin líneas sin clasificar → 0', async () => {
    expect(await queryTaxReportUnclassified(db, T, S, '2026-10-01', '2026-10-31', tables))
      .toEqual({ label: 'Sin clasificar', base: 0, lineCount: 0, saleCount: 0 })
  })
})

describe('D-13 diagnóstico: ventas sin clasificar', () => {
  it('cuenta las ventas con líneas UNCLASSIFIED del periodo (sin periodo: todas las de la tienda)', async () => {
    const run = async (period?: { startAt: string, endAt: string }) =>
      (await runTaxDiagnostics(db, { schema: T, idStore: S, period })).checks.find(c => c.key === 'unclassifiedSales')

    expect(await run({ startAt: '2026-11-01 05:00:00', endAt: '2026-12-01 05:00:00' }))
      .toMatchObject({ status: 'WARN', count: 3, detail: [{ pCodeRef: 'R1', lines: 1 }, { pCodeRef: 'R2', lines: 2 }, { pCodeRef: 'R3', lines: 1 }] })
    expect((await run())?.count).toBe(4)
    expect((await run({ startAt: '2026-10-01 05:00:00', endAt: '2026-11-01 05:00:00' }))).toMatchObject({ status: 'OK', count: 0 })
  })
})
