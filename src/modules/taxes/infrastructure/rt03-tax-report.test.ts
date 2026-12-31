/** @jest-environment node */
/**
 * RED TEAM 03 — reporte fiscal sobre SQLite en memoria: N28 (devoluciones con la familia del catálogo vigente),
 * cortes de periodo D-1 (America/Bogota), filtros inclusivos/exclusivos y conciliación 2408/2495.
 * Oráculo escrito a mano. `it.failing` = hallazgo REPRODUCIDO.
 */
import { Sequelize } from 'sequelize'

import {
 colombiaCivilDate, rateAt, TAX_CATALOG, type TaxCategory
} from '../domain/tax-catalog'
import {
 buildActivityRows, buildTaxReport, reconcileTaxReport, taxReportDays
} from '../domain/tax-report'
import {
 queryTaxReport, queryTaxReportByActivity, taxReportRange
} from './tax-report.query'

const T = 'tenant_rt03'
const TABLES = {
  STATUS_ORDER_MODEL: 'orders_statuses', ORDER_STATUS_TYPE_MODEL: 'orders_statuses_types', SALE_TAX_LINE_MODEL: 'sale_tax_lines',
  SALE_REFUNDS_MODEL: 'sale_refunds', SALE_REFUND_ITEMS_MODEL: 'sale_refund_items', PRODUCT_SOLD_MODEL: 'product_models_sold'
}
let db: Sequelize
const catalog = TAX_CATALOG as unknown as Record<string, TaxCategory>
const withCatalog = async (code: string, patch: Partial<TaxCategory>, fn: () => Promise<void>): Promise<void> => {
  const original = catalog[code]

  catalog[code] = { ...original, ...patch }
  try { await fn() } finally { catalog[code] = original }
}
let n = 0
const sale = async (store: string, createdAt: string, code: string, base: number, tax: number, opts: { state?: number, family?: string | null, dian?: string | null, eaId?: string | null, kind?: string, rate?: number } = {}) => {
  const id = `S${++n}`
  const kind = opts.kind ?? 'PERCENT'
  const rate = opts.rate ?? Number(catalog[code]?.rates[0]?.rate ?? 0)
  const family = opts.family === undefined ? catalog[code]?.family ?? null : opts.family
  const dian = opts.dian === undefined ? catalog[code]?.dianCode ?? null : opts.dian

  await db.query(`INSERT INTO "${T}.orders_statuses" VALUES (?,?,?,?,?,NULL,NULL)`, { replacements: [id, store, opts.state === 5 ? 'cancel' : 'ok', createdAt, `REF-${id}`] })
  await db.query(`INSERT INTO "${T}.sale_tax_lines" VALUES (?,?,?,?,?,?,?,?,?,?)`, { replacements: [`L${id}`, store, id, code, kind, rate, base, tax, family, dian] })
  await db.query(`INSERT INTO "${T}.product_models_sold" VALUES (?,?,?,?,?,?,?,?,?,?)`, { replacements: [`P${id}`, `REF-${id}`, code, kind, rate, base, tax, family, dian, opts.eaId ?? null] })

  return id
}
const refund = async (store: string, saleId: string, confirmedAt: string, code: string, baseMinor: number, taxMinor: number, opts: { status?: string, version?: number } = {}) => {
  const id = `R${++n}`

  await db.query(`INSERT INTO "${T}.sale_refunds" VALUES (?,?,?,?,?,?)`, { replacements: [id, store, saleId, opts.status ?? 'COMPLETED', opts.version ?? 1, confirmedAt] })
  await db.query(`INSERT INTO "${T}.sale_refund_items" VALUES (?,?,?,?,?,?,?)`, { replacements: [`I${id}`, store, id, code, Number(catalog[code]?.rates[0]?.rate ?? 0), baseMinor, taxMinor] })
}
const report = (store: string, from: string, to: string) => queryTaxReport(db, T, store, from, to, TABLES)
const tax = async (store: string, from: string, to: string) => (await report(store, from, to)).totals.netTax

beforeAll(async () => {
  db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
  await db.query(`CREATE TABLE "${T}.orders_statuses_types" ("idStatus" TEXT PRIMARY KEY, "state" INTEGER)`)
  await db.query(`CREATE TABLE "${T}.orders_statuses" ("stPId" TEXT PRIMARY KEY, "idStore" TEXT, "idStatus" TEXT, "createdAt" TEXT, "pCodeRef" TEXT, "taxDeliveryTotal" REAL, "taxDeliveryCode" TEXT)`)
  await db.query(`CREATE TABLE "${T}.sale_tax_lines" ("id" TEXT PRIMARY KEY, "idStore" TEXT, "saleId" TEXT, "taxCode" TEXT, "taxKind" TEXT, "rate" REAL, "base" REAL, "tax" REAL, "family" TEXT, "dianCode" TEXT)`)
  await db.query(`CREATE TABLE "${T}.product_models_sold" ("pId" TEXT PRIMARY KEY, "pCodeRef" TEXT, "taxCode" TEXT, "taxKind" TEXT, "taxRate" REAL, "taxBase" REAL, "taxAmount" REAL, "taxFamily" TEXT, "taxDianCode" TEXT, "eaId" TEXT)`)
  await db.query(`CREATE TABLE "${T}.sale_refunds" ("id" TEXT PRIMARY KEY, "idStore" TEXT, "saleId" TEXT, "status" TEXT, "taxEngineVersion" INTEGER, "confirmedAt" TEXT)`)
  await db.query(`CREATE TABLE "${T}.sale_refund_items" ("id" TEXT PRIMARY KEY, "idStore" TEXT, "refundId" TEXT, "taxCode" TEXT, "taxRate" REAL, "taxBaseMinor" INTEGER, "taxAmountMinor" INTEGER)`)
  await db.query(`INSERT INTO "${T}.orders_statuses_types" VALUES ('ok', 4), ('cancel', 5)`)
})
afterAll(async () => { await db.close() })

describe('N28 — devoluciones con la familia del catálogo vigente', () => {
  const STORE = 'n28'
  const ledger = [{ concept: 'TAX_PAYABLE_VAT' as const, accountCode: '2408', netCreditMinor: 95000n }, { concept: 'TAX_PAYABLE_INC' as const, accountCode: '2495', netCreditMinor: 7300n }]

  beforeAll(async () => {
    // Venta IVA19 10.000/1.900 (familia congelada IVA/01) y devolución parcial 5.000/950; bolsa 2 u (146) y devolución 1 u (73).
    const s = await sale(STORE, '2026-11-10 15:00:00.000 +00:00', 'IVA_19', 10000, 1900)

    await refund(STORE, s, '2026-11-20T15:00:00.000Z', 'IVA_19', 500000, 95000)
    const b = await sale(STORE, '2026-11-10 16:00:00.000 +00:00', 'INC_BOLSA', 54, 146, { kind: 'PER_UNIT', rate: 0 })

    await refund(STORE, b, '2026-11-20T16:00:00.000Z', 'INC_BOLSA', 2700, 7300)
  })

  it('control (catálogo sin cambios): IVA neto 950, BOLSA neto 73; conciliación cuadrada', async () => {
    const r = await report(STORE, '2026-11-01', '2026-11-30')

    expect(r.totals.byFamily).toEqual([{ family: 'BOLSA', netTax: 73 }, { family: 'IVA', netTax: 950 }])
    expect(reconcileTaxReport(r, ledger).balanced).toBe(true)
  })

  it('RT-03-06 (H9): IVA_19 recategorizado a INC/04 → la devolución resta del IVA congelado (un solo renglón IVA 950); conciliación cuadrada', async () => {
    await withCatalog('IVA_19', { family: 'INC', dianCode: '04' }, async () => {
      const r = await report(STORE, '2026-11-01', '2026-11-30')

      expect(r.rows.filter(x => x.taxCode === 'IVA_19').map(x => [x.family, x.salesTax, x.refundTax, x.netTax])).toEqual([['IVA', 1900, 950, 950]])
      expect(r.totals.byFamily).toEqual([{ family: 'BOLSA', netTax: 73 }, { family: 'IVA', netTax: 950 }])
      const recon = reconcileTaxReport(r, ledger)

      expect(recon.lines.map(l => [l.concept, l.difference])).toEqual([['TAX_PAYABLE_VAT', 0], ['TAX_PAYABLE_INC', 0]])
      expect(recon.balanced).toBe(true)
      // byActivity: la fila REFUND también usa la familia congelada de la venta.
      const act = await queryTaxReportByActivity(db, T, STORE, '2026-11-01', '2026-11-30', async () => new Map(), TABLES)

      expect(act.filter(a => a.concept === 'REFUND' && a.taxCode === 'IVA_19').map(a => [a.family, a.salesTax])).toEqual([['IVA', -950]])
    })
  })

  it('RT-03-06 (H9, bolsa): INC_BOLSA con tributo DIAN distinto → venta y devolución siguen en BOLSA (146 − 73)', async () => {
    await withCatalog('INC_BOLSA', { dianCode: '04' as never }, async () => {
      const r = await report(STORE, '2026-11-01', '2026-11-30')

      expect(r.totals.byFamily).toEqual([{ family: 'BOLSA', netTax: 73 }, { family: 'IVA', netTax: 950 }])
      expect(reconcileTaxReport(r, ledger).balanced).toBe(true)
    })
  })

  it('H9 fallback: venta anterior a R9.06 (sale_tax_lines sin familia) → la devolución usa el catálogo vigente, igual que su venta', async () => {
    const LEGACY = 'n28-legacy'
    const s = await sale(LEGACY, '2026-11-10 15:00:00.000 +00:00', 'IVA_19', 10000, 1900, { family: null, dian: null })

    await refund(LEGACY, s, '2026-11-20T15:00:00.000Z', 'IVA_19', 500000, 95000)
    await withCatalog('IVA_19', { family: 'INC', dianCode: '04' }, async () => {
      const r = await report(LEGACY, '2026-11-01', '2026-11-30')

      expect(r.rows.map(x => [x.family, x.salesTax, x.refundTax, x.netTax])).toEqual([['INC', 1900, 950, 950]])
    })
  })
})

describe('D-1 cortes de periodo (America/Bogota) e inclusividad', () => {
  const STORE = 'periods'

  beforeAll(async () => {
    // Impuestos potencia de 2 para identificar cada venta en la suma.
    await sale(STORE, '2026-12-01 04:59:59.999 +00:00', 'IVA_19', 0, 1) //   30-nov 23:59:59.999 Bogotá
    const d1 = await sale(STORE, '2026-12-01 05:00:00.000 +00:00', 'IVA_19', 0, 2) // 01-dic 00:00

    await sale(STORE, '2027-01-01 04:59:59.999 +00:00', 'IVA_19', 0, 4) //   31-dic 23:59:59.999
    await sale(STORE, '2027-01-01 05:00:00.000 +00:00', 'IVA_19', 0, 8) //   01-ene 00:00
    await sale(STORE, '2028-03-01 04:59:59.999 +00:00', 'IVA_19', 0, 16) //  29-feb-2028 23:59:59.999
    await sale(STORE, '2028-03-01 05:00:00.000 +00:00', 'IVA_19', 0, 32) //  01-mar-2028 00:00
    await sale(STORE, '2028-02-29 05:00:00.000 +00:00', 'IVA_19', 0, 64) //  29-feb-2028 00:00
    await sale(STORE, '2026-12-15 15:00:00.000 +00:00', 'IVA_19', 0, 128, { state: 5 }) // anulada
    await sale('otra', '2026-12-15 15:00:00.000 +00:00', 'IVA_19', 0, 256) // otra tienda
    // Devoluciones de la venta d1 en el borde (confirmedAt ISO Z, formato del camino real).
    await refund(STORE, d1, '2026-12-01T04:59:59.999Z', 'IVA_19', 0, 100) // nov
    await refund(STORE, d1, '2026-12-01T05:00:00.000Z', 'IVA_19', 0, 200) // dic
    await refund(STORE, d1, '2026-12-10T05:00:00.000Z', 'IVA_19', 0, 400, { status: 'PENDING' })
    await refund(STORE, d1, '2026-12-10T05:00:00.000Z', 'IVA_19', 0, 800, { version: 0 })
  })

  it('nov-2026 = venta 23:59:59.999 (1) − devolución 23:59:59.999 (1,00) = 0', async () => {
    expect(await tax(STORE, '2026-11-01', '2026-11-30')).toBe(0)
  })
  it('dic-2026 = 2 + 4 − 2,00 (devolución 00:00) = 4; sin anulada, pendiente, sin versión ni otra tienda', async () => {
    expect(await tax(STORE, '2026-12-01', '2026-12-31')).toBe(4)
  })
  it('última venta del año (31-dic 23:59:59.999) sola en su día; 1-ene 00:00 en 2027', async () => {
    expect(await tax(STORE, '2026-12-31', '2026-12-31')).toBe(4)
    expect(await tax(STORE, '2027-01-01', '2027-01-31')).toBe(8)
  })
  it('febrero bisiesto 2028: 29-feb 00:00 y 23:59:59.999 (80); 1-mar 00:00 en marzo (32)', async () => {
    expect(await tax(STORE, '2028-02-01', '2028-02-29')).toBe(80)
    expect(await tax(STORE, '2028-02-29', '2028-02-29')).toBe(80)
    expect(await tax(STORE, '2028-03-01', '2028-03-31')).toBe(32)
  })
  it('límites del rango almacenado: [05:00Z del día inicial, 05:00Z del día siguiente al final)', () => {
    expect(taxReportRange('2026-11-01', '2026-11-30')).toEqual({ startAt: '2026-11-01 05:00:00.000 +00:00', endAt: '2026-12-01 05:00:00.000 +00:00' })
  })
  it('taxReportDays: instantes a días civiles de Bogotá; rango invertido → error', () => {
    expect(taxReportDays(new Date('2026-12-01T04:59:59.999Z'), new Date('2026-12-01T05:00:00.000Z'))).toEqual({ fromDate: '2026-11-30', toDate: '2026-12-01' })
    expect(() => taxReportDays(new Date('2026-12-02T12:00:00Z'), new Date('2026-12-01T12:00:00Z'))).toThrow('anterior')
    expect(colombiaCivilDate(new Date('2028-03-01T04:59:59.999Z'))).toBe('2028-02-29')
  })
  it('fecha civil inexistente (2027-02-29) → error explícito, no un rango corrido (fail-safe)', () => {
    expect(() => taxReportRange('2027-02-29', '2027-02-29')).toThrow('Invalid custom range dates')
  })
})

describe('byActivity con códigos compartidos (N18)', () => {
  const STORE = 'n18'

  it('IVA_19 en dos actividades dentro del mismo periodo: byActivity separa por eaId y Σ = totals', async () => {
    await sale(STORE, '2026-12-05 15:00:00.000 +00:00', 'IVA_19', 10000, 1900, { eaId: 'EA-4711' })
    await sale(STORE, '2026-12-05 16:00:00.000 +00:00', 'IVA_19', 20000, 3800, { eaId: 'EA-5611' })
    await sale(STORE, '2026-12-05 17:00:00.000 +00:00', 'INC_8', 10000, 800, { eaId: 'EA-5611' })
    const r = await report(STORE, '2026-12-01', '2026-12-31')
    const act = await queryTaxReportByActivity(db, T, STORE, '2026-12-01', '2026-12-31',
      async ids => new Map(ids.map(id => [id, { code: id.slice(3), name: id }])), TABLES)

    expect(act.map(a => [a.activityCode, a.taxCode, a.salesTax])).toEqual([['4711', 'IVA_19', 1900], ['5611', 'INC_8', 800], ['5611', 'IVA_19', 3800]])
    expect(act.reduce((s, a) => s + Math.round(a.salesTax * 100), 0)).toBe(Math.round(r.totals.netTax * 100))
    expect(buildActivityRows([], new Map(), { refunds: [{ taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: 1, tax: 1 }] })[0].salesTax).toBe(-1)
  })
})

describe('vigencia de tarifas (R4.04)', () => {
  it('validTo es inclusivo en fecha civil de Bogotá: el último día (23:59:59.999) usa la tarifa vieja; el siguiente 00:00 la nueva', async () => {
    await withCatalog('IVA_5', { rates: [{ rate: 5, validFrom: '2017-01-01', validTo: '2026-12-31' }, { rate: 19, validFrom: '2027-01-01', validTo: null }] }, async () => {
      expect(rateAt('IVA_5', new Date('2027-01-01T04:59:59.999Z'))?.rate).toBe(5)
      expect(rateAt('IVA_5', new Date('2027-01-01T05:00:00.000Z'))?.rate).toBe(19)
    })
  })
})

describe('H11 montos inválidos en el reporte fiscal', () => {
  const row = (tax: unknown) => ({ taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: 100, tax: tax as number })

  it('NULL (SUM sin filas) cuenta como 0', () => {
    expect(buildTaxReport({ from: 'a', to: 'b', sales: [row(null)] }).totals.netTax).toBe(0)
  })
  it.each(['abc', '', 'NaN', Infinity])('valor no numérico %p → error explícito (no 0 silencioso)', bad => {
    expect(() => buildTaxReport({ from: 'a', to: 'b', sales: [row(bad)] })).toThrow('TAX_REPORT_INVALID_AMOUNT')
    expect(() => buildActivityRows([{ ...row(bad), eaId: null }], new Map())).toThrow('TAX_REPORT_INVALID_AMOUNT')
    expect(() => reconcileTaxReport({ rows: [] }, [], [{ taxCode: 'IVA_19', tax: bad as number }])).toThrow('TAX_REPORT_INVALID_AMOUNT')
  })
})
