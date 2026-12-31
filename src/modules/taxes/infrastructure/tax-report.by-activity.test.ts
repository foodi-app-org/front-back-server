/** @jest-environment node */
/**
 * R5.04 (MUL-3/MUL-4): reporte fiscal por actividad con SQL real sobre SQLite en memoria (misma convención
 * `"tenant.tabla"` que tax-report.query.test.ts). Ventas sin `eaId` (históricas) → "Sin actividad".
 */
import { Sequelize } from 'sequelize'
import { up as freezeTaxFamily } from '@modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261201165000-freeze-tax-family'

import { NO_ACTIVITY_LABEL } from '../domain/tax-report'
import { queryTaxReport, queryTaxReportByActivity } from './tax-report.query'

const T = 'tenant_store1'
const TABLES = {
  STATUS_ORDER_MODEL: 'orders_statuses', ORDER_STATUS_TYPE_MODEL: 'orders_statuses_types', SALE_TAX_LINE_MODEL: 'sale_tax_lines',
  SALE_REFUNDS_MODEL: 'sale_refunds', SALE_REFUND_ITEMS_MODEL: 'sale_refund_items', PRODUCT_SOLD_MODEL: 'product_models_sold'
}
/** Tablas de domicilio/devoluciones (vacías en T; con datos en el caso H3). */
const createFiscalTables = async (tenant: string): Promise<void> => {
  await db.query(`CREATE TABLE "${tenant}.sale_tax_lines" ("id" TEXT PRIMARY KEY, "idStore" TEXT, "saleId" TEXT, "taxCode" TEXT,
    "taxKind" TEXT, "rate" REAL, "base" REAL, "tax" REAL)`)
  await db.query(`CREATE TABLE "${tenant}.sale_refunds" ("id" TEXT PRIMARY KEY, "idStore" TEXT, "saleId" TEXT, "status" TEXT,
    "taxEngineVersion" INTEGER, "confirmedAt" TEXT)`)
  await db.query(`CREATE TABLE "${tenant}.sale_refund_items" ("id" TEXT PRIMARY KEY, "idStore" TEXT, "refundId" TEXT,
    "taxCode" TEXT, "taxRate" REAL, "taxBaseMinor" INTEGER, "taxAmountMinor" INTEGER)`)
}
const stored = (iso: string) => `${iso.replace('T', ' ').replace('Z', '')} +00:00`
const ACTIVITIES = new Map([['ea-5611', { code: '5611', name: 'Expendio a la mesa de comidas preparadas' }], ['ea-4711', { code: '4711', name: 'Comercio al por menor en supermercados' }]])
let db: Sequelize

beforeAll(async () => {
  db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
  await db.query(`CREATE TABLE "${T}.orders_statuses_types" ("idStatus" TEXT PRIMARY KEY, "state" INTEGER)`)
  await db.query(`CREATE TABLE "${T}.orders_statuses" ("stPId" TEXT PRIMARY KEY, "idStore" TEXT, "pCodeRef" TEXT, "idStatus" TEXT, "createdAt" TEXT,
    "taxDeliveryTotal" REAL, "taxDeliveryCode" TEXT)`)
  await createFiscalTables(T)
  await db.query(`CREATE TABLE "${T}.product_models_sold" ("pId" TEXT, "pCodeRef" TEXT, "eaId" TEXT, "taxCode" TEXT, "taxKind" TEXT,
    "taxRate" REAL, "taxBase" REAL, "taxAmount" REAL)`)
  await db.query(`INSERT INTO "${T}.orders_statuses_types" VALUES ('concluded', 4), ('annulled', 5)`)
  const sales: Array<[string, string, string, string]> = [
    ['S1', 'store1', 'concluded', '2026-11-10T15:00:00.000Z'], // caso 6: mixta restaurante + supermercado
    ['S2', 'store1', 'concluded', '2026-11-11T15:00:00.000Z'], // histórica: sin eaId
    ['S3', 'store1', 'annulled', '2026-11-12T15:00:00.000Z'],
    ['S4', 'store1', 'concluded', '2026-12-01T06:00:00.000Z'], // fuera del rango civil de Bogotá
    ['S5', 'other', 'concluded', '2026-11-12T15:00:00.000Z']
  ]

  for (const [id, store, status, at] of sales) {
    await db.query(`INSERT INTO "${T}.orders_statuses" VALUES (?, ?, ?, ?, ?, NULL, NULL)`, { replacements: [id, store, `REF-${id}`, status, stored(at)] })
  }
  const lines: Array<[string, string, string | null, string | null, string | null, number | null, number | null, number | null]> = [
    ['p1', 'S1', 'ea-5611', 'INC_8', 'PERCENT', 8, 10000, 800],
    ['p2', 'S1', 'ea-4711', 'IVA_19', 'PERCENT', 19, 10000, 1900],
    ['p3', 'S1', 'ea-4711', 'IVA_5', 'PERCENT', 5, 10000, 500],
    ['p4', 'S2', null, 'IVA_19', 'PERCENT', 19, 5000, 950],
    ['p5', 'S2', 'ea-4711', null, null, null, null, null], // sin snapshot fiscal: fuera
    ['p6', 'S3', 'ea-4711', 'IVA_19', 'PERCENT', 19, 90000, 17100],
    ['p7', 'S4', 'ea-4711', 'IVA_19', 'PERCENT', 19, 1000, 190],
    ['p8', 'S5', 'ea-4711', 'IVA_19', 'PERCENT', 19, 7000, 1330]
  ]

  for (const [pId, sale, eaId, code, kind, rate, base, tax] of lines) {
    await db.query(`INSERT INTO "${T}.product_models_sold" VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, { replacements: [pId, `REF-${sale}`, eaId, code, kind, rate, base, tax] })
  }
  // R9.06: columnas congeladas aditivas; las filas sembradas quedan en null (ventas anteriores → catálogo).
  await freezeTaxFamily(db.getQueryInterface(), T)
})

afterAll(async () => { await db.close() })

describe('R5.04 taxReport.byActivity (SQL real)', () => {
  it('agrupa por actividad y tarifa; sin eaId → "Sin actividad"; excluye anuladas, fuera de rango, otra tienda y líneas sin snapshot', async () => {
    const lookup = jest.fn(async () => ACTIVITIES)
    const rows = await queryTaxReportByActivity(db, T, 'store1', '2026-11-01', '2026-11-30', lookup, TABLES)

    expect(lookup).toHaveBeenCalledWith(expect.arrayContaining(['ea-5611', 'ea-4711']))
    expect(rows).toEqual([
      { concept: 'ACTIVITY', eaId: 'ea-4711', activityCode: '4711', activityName: 'Comercio al por menor en supermercados', taxCode: 'IVA_19', label: 'IVA 19%', family: 'IVA', rate: 19, salesBase: 10000, salesTax: 1900, saleCount: 1 },
      { concept: 'ACTIVITY', eaId: 'ea-4711', activityCode: '4711', activityName: 'Comercio al por menor en supermercados', taxCode: 'IVA_5', label: expect.any(String), family: 'IVA', rate: 5, salesBase: 10000, salesTax: 500, saleCount: 1 },
      { concept: 'ACTIVITY', eaId: 'ea-5611', activityCode: '5611', activityName: 'Expendio a la mesa de comidas preparadas', taxCode: 'INC_8', label: 'Impuesto al consumo 8%', family: 'INC', rate: 8, salesBase: 10000, salesTax: 800, saleCount: 1 },
      { concept: 'ACTIVITY', eaId: null, activityCode: null, activityName: NO_ACTIVITY_LABEL, taxCode: 'IVA_19', label: 'IVA 19%', family: 'IVA', rate: 19, salesBase: 5000, salesTax: 950, saleCount: 1 }
    ])
    expect(NO_ACTIVITY_LABEL).toBe('Sin actividad')
  })

  it('sin ventas con actividad no consulta el catálogo de actividades', async () => {
    const lookup = jest.fn(async () => ACTIVITIES)
    const rows = await queryTaxReportByActivity(db, T, 'store1', '2026-11-11', '2026-11-11', lookup, TABLES)

    expect(lookup).not.toHaveBeenCalled()
    expect(rows).toEqual([expect.objectContaining({ eaId: null, activityName: 'Sin actividad', salesBase: 5000, salesTax: 950 })])
  })

  it('H3: Σ byActivity (mercancía + domicilio + devoluciones negativas) = totals del reporte', async () => {
    const T2 = 'tenant_store2'

    await db.query(`CREATE TABLE "${T2}.orders_statuses_types" ("idStatus" TEXT PRIMARY KEY, "state" INTEGER)`)
    await db.query(`INSERT INTO "${T2}.orders_statuses_types" VALUES ('concluded', 4), ('annulled', 5)`)
    await db.query(`CREATE TABLE "${T2}.orders_statuses" ("stPId" TEXT PRIMARY KEY, "idStore" TEXT, "pCodeRef" TEXT, "idStatus" TEXT, "createdAt" TEXT,
      "taxDeliveryTotal" REAL, "taxDeliveryCode" TEXT)`)
    await db.query(`CREATE TABLE "${T2}.product_models_sold" ("pId" TEXT, "pCodeRef" TEXT, "eaId" TEXT, "taxCode" TEXT, "taxKind" TEXT,
      "taxRate" REAL, "taxBase" REAL, "taxAmount" REAL)`)
    await createFiscalTables(T2)
    // Venta 11.900 IVA 19% incluido (10.000 + 1.900) + domicilio propio 5.000 gravado incluido (4.201,68 + 798,32).
    await db.query(`INSERT INTO "${T2}.orders_statuses" VALUES ('S1', 'store2', 'REF-S1', 'concluded', ?, 798.32, 'IVA_19')`, { replacements: [stored('2026-11-10T15:00:00.000Z')] })
    await db.query(`INSERT INTO "${T2}.product_models_sold" VALUES ('p1', 'REF-S1', 'ea-4711', 'IVA_19', 'PERCENT', 19, 10000, 1900)`)
    // sale_tax_lines: mercancía + domicilio fusionados (mergeDeliveryTax).
    await db.query(`INSERT INTO "${T2}.sale_tax_lines" VALUES ('L1', 'store2', 'S1', 'IVA_19', 'PERCENT', 19, 14201.68, 2698.32)`)
    // Devolución de 1/3 de la mercancía (3.333,33 + 633,33), confirmada en el periodo.
    await db.query(`INSERT INTO "${T2}.sale_refunds" VALUES ('R1', 'store2', 'S1', 'COMPLETED', 1, '2026-11-20T15:00:00.000Z')`)
    await db.query(`INSERT INTO "${T2}.sale_refund_items" VALUES ('RI1', 'store2', 'R1', 'IVA_19', 19, 333333, 63333)`)

    await freezeTaxFamily(db.getQueryInterface(), T2)
    const report = await queryTaxReport(db, T2, 'store2', '2026-11-01', '2026-11-30', TABLES)
    const rows = await queryTaxReportByActivity(db, T2, 'store2', '2026-11-01', '2026-11-30', async () => ACTIVITIES, TABLES)

    expect(rows.map(r => [r.concept, r.activityName, r.salesBase, r.salesTax])).toEqual([
      ['ACTIVITY', 'Comercio al por menor en supermercados', 10000, 1900],
      ['DELIVERY', 'Domicilio', 4201.68, 798.32],
      ['REFUND', 'Devoluciones', -3333.33, -633.33]
    ])
    expect([report.totals.netBase, report.totals.netTax]).toEqual([10868.35, 2064.99])
    const sum = (pick: (r: typeof rows[number]) => number) => rows.reduce((acc, r) => acc + Math.round(pick(r) * 100), 0) / 100

    expect([sum(r => r.salesBase), sum(r => r.salesTax)]).toEqual([report.totals.netBase, report.totals.netTax])
  })

  it('H9: el domicilio casa la mercancía por (venta, código) aunque la tarifa del snapshot no coincida (NULL/escala) y con bolsa PER_UNIT', async () => {
    const T3 = 'tenant_store3'

    await db.query(`CREATE TABLE "${T3}.orders_statuses_types" ("idStatus" TEXT PRIMARY KEY, "state" INTEGER)`)
    await db.query(`INSERT INTO "${T3}.orders_statuses_types" VALUES ('concluded', 4)`)
    await db.query(`CREATE TABLE "${T3}.orders_statuses" ("stPId" TEXT PRIMARY KEY, "idStore" TEXT, "pCodeRef" TEXT, "idStatus" TEXT, "createdAt" TEXT,
      "taxDeliveryTotal" REAL, "taxDeliveryCode" TEXT)`)
    await db.query(`CREATE TABLE "${T3}.product_models_sold" ("pId" TEXT, "pCodeRef" TEXT, "eaId" TEXT, "taxCode" TEXT, "taxKind" TEXT,
      "taxRate" REAL, "taxBase" REAL, "taxAmount" REAL)`)
    await createFiscalTables(T3)
    await db.query(`INSERT INTO "${T3}.orders_statuses" VALUES ('S1', 'store3', 'REF-S1', 'concluded', ?, 798.32, 'IVA_19')`, { replacements: [stored('2026-11-10T15:00:00.000Z')] })
    // Snapshot de mercancía con taxRate NULL (no casa por tarifa con sale_tax_lines.rate = 19) + bolsa PER_UNIT.
    await db.query(`INSERT INTO "${T3}.product_models_sold" VALUES ('p1', 'REF-S1', 'ea-4711', 'IVA_19', 'PERCENT', NULL, 10000, 1900),
      ('p2', 'REF-S1', 'ea-4711', 'INC_BOLSA', 'PER_UNIT', NULL, 0, 73)`)
    await db.query(`INSERT INTO "${T3}.sale_tax_lines" VALUES ('L1', 'store3', 'S1', 'IVA_19', 'PERCENT', 19, 14201.68, 2698.32),
      ('L2', 'store3', 'S1', 'INC_BOLSA', 'PER_UNIT', 0, 0, 73)`)
    await freezeTaxFamily(db.getQueryInterface(), T3)
    const report = await queryTaxReport(db, T3, 'store3', '2026-11-01', '2026-11-30', TABLES)
    const rows = await queryTaxReportByActivity(db, T3, 'store3', '2026-11-01', '2026-11-30', async () => ACTIVITIES, TABLES)

    expect(rows.filter(r => r.concept === 'DELIVERY').map(r => [r.taxCode, r.salesBase, r.salesTax])).toEqual([['IVA_19', 4201.68, 798.32]])
    const sum = (pick: (r: typeof rows[number]) => number) => rows.reduce((acc, r) => acc + Math.round(pick(r) * 100), 0) / 100

    expect([sum(r => r.salesBase), sum(r => r.salesTax)]).toEqual([report.totals.netBase, report.totals.netTax])
    expect([report.totals.netBase, report.totals.netTax]).toEqual([14201.68, 2771.32])
  })
})
