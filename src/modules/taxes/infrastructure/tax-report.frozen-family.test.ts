/** @jest-environment node */
/**
 * R9.06 (DAT-5/DIAN-8): la familia y el tributo DIAN congelados al vender mandan en el reporte histórico;
 * las ventas anteriores (sin valor congelado) usan el catálogo vigente como fallback.
 */
import { up as freezeTaxFamily } from '@modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261201165000-freeze-tax-family'
import { Sequelize } from 'sequelize'

import { frozenTaxCategory } from '../domain/sale-tax-snapshot'
import { TAX_CATALOG, type TaxCategory } from '../domain/tax-catalog'
import { buildActivityRows, reconcileTaxReport } from '../domain/tax-report'
import { queryTaxReport } from './tax-report.query'

const T = 'tenant_frozen'
const TABLES = {
  STATUS_ORDER_MODEL: 'orders_statuses', ORDER_STATUS_TYPE_MODEL: 'orders_statuses_types', SALE_TAX_LINE_MODEL: 'sale_tax_lines',
  SALE_REFUNDS_MODEL: 'sale_refunds', SALE_REFUND_ITEMS_MODEL: 'sale_refund_items'
}
let db: Sequelize
const catalog = TAX_CATALOG as unknown as Record<string, TaxCategory>
const original = { ...catalog.IVA_19 }
/** Recategoriza IVA_19 en el catálogo (como si un despliegue lo cambiara) durante `fn`. */
const withRecategorizedIva19 = async (fn: () => Promise<void>): Promise<void> => {
  catalog.IVA_19 = { ...original, family: 'INC', dianCode: '04' }
  try { await fn() } finally { catalog.IVA_19 = original }
}

beforeAll(async () => {
  db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
  await db.query(`CREATE TABLE "${T}.orders_statuses_types" ("idStatus" TEXT PRIMARY KEY, "state" INTEGER)`)
  await db.query(`CREATE TABLE "${T}.orders_statuses" ("stPId" TEXT PRIMARY KEY, "idStatus" TEXT, "createdAt" TEXT)`)
  await db.query(`CREATE TABLE "${T}.sale_tax_lines" ("id" TEXT PRIMARY KEY, "idStore" TEXT, "saleId" TEXT, "taxCode" TEXT, "taxKind" TEXT,
    "rate" REAL, "base" REAL, "tax" REAL, "createdAt" TEXT)`)
  await db.query(`CREATE TABLE "${T}.sale_refunds" ("id" TEXT PRIMARY KEY, "idStore" TEXT, "saleId" TEXT, "status" TEXT, "taxEngineVersion" INTEGER, "confirmedAt" TEXT)`)
  await db.query(`CREATE TABLE "${T}.sale_refund_items" ("id" TEXT PRIMARY KEY, "idStore" TEXT, "refundId" TEXT, "taxCode" TEXT, "taxRate" REAL,
    "taxBaseMinor" INTEGER, "taxAmountMinor" INTEGER)`)
  await freezeTaxFamily(db.getQueryInterface(), T)
  await db.query(`INSERT INTO "${T}.orders_statuses_types" VALUES ('concluded', 4)`)
  await db.query(`INSERT INTO "${T}.orders_statuses" VALUES ('OLD', 'concluded', '2026-11-10 15:00:00.000 +00:00'), ('NEW', 'concluded', '2026-11-11 15:00:00.000 +00:00')`)
  // OLD: venta anterior a R9.06 (sin congelar). NEW: venta con la familia/tributo congelados al vender.
  const { taxFamily, taxDianCode } = frozenTaxCategory('IVA_19')

  await db.query(`INSERT INTO "${T}.sale_tax_lines" ("id","idStore","saleId","taxCode","taxKind","rate","base","tax","createdAt","family","dianCode")
    VALUES ('L1','store1','OLD','IVA_19','PERCENT',19,10000,1900,'x',NULL,NULL), ('L2','store1','NEW','IVA_19','PERCENT',19,20000,3800,'x',?,?)`,
  { replacements: [taxFamily, taxDianCode] })
})
afterAll(async () => { await db.close() })

describe('R9.06 familia congelada en el reporte fiscal', () => {
  it('congela la familia/tributo del catálogo al vender; código desconocido → null', () => {
    expect(frozenTaxCategory('IVA_19')).toEqual({ taxFamily: 'IVA', taxDianCode: '01' })
    expect(frozenTaxCategory('INC_BOLSA')).toEqual({ taxFamily: TAX_CATALOG.INC_BOLSA.family, taxDianCode: '22' })
    expect(frozenTaxCategory('NO_EXISTE')).toEqual({ taxFamily: null, taxDianCode: null })
  })

  it('catálogo vigente: venta vieja y nueva caen en la misma fila IVA', async () => {
    const report = await queryTaxReport(db, T, 'store1', '2026-11-01', '2026-11-30', TABLES)

    expect(report.rows.map(r => [r.family, r.salesTax, r.saleCount])).toEqual([['IVA', 5700, 2]])
  })

  it('recategorizar IVA_19 en el catálogo no altera la venta congelada; la vieja usa el catálogo', async () => {
    await withRecategorizedIva19(async () => {
      const report = await queryTaxReport(db, T, 'store1', '2026-11-01', '2026-11-30', TABLES)

      expect(report.rows.map(r => [r.taxCode, r.family, r.salesTax, r.saleCount])).toEqual([['IVA_19', 'INC', 1900, 1], ['IVA_19', 'IVA', 3800, 1]])
      expect(report.totals.byFamily).toEqual([{ family: 'INC', netTax: 1900 }, { family: 'IVA', netTax: 3800 }])
      // Conciliación: el desfase de una venta congelada sigue en el concepto IVA (TAX_PAYABLE_FAMILIES).
      const recon = reconcileTaxReport(report, [], [{ taxCode: 'IVA_19', family: 'IVA', dianCode: '01', tax: 3800 }])

      expect(recon.lines.find(l => l.concept === 'TAX_PAYABLE_VAT')).toMatchObject({ reportNetTax: 3800, timingAdjustment: 3800 })
      // byActivity (mercancía, domicilio, devoluciones) también usa el valor congelado.
      const rows = buildActivityRows([{ eaId: null, taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: 1, tax: 1, family: 'IVA', dianCode: '01' }], new Map(),
        { delivery: [{ taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: 1, tax: 1, family: 'IVA', dianCode: '01' }] })

      expect(rows.map(r => r.family)).toEqual(['IVA', 'IVA'])
    })
  })

  it('tributo DIAN 22 congelado → BOLSA aunque la familia sea INC', () => {
    const rows = buildActivityRows([{ eaId: null, taxCode: 'X', taxKind: 'PER_UNIT', rate: 0, base: 0, tax: 66, family: 'INC', dianCode: '22' }], new Map())

    expect(rows[0].family).toBe('BOLSA')
  })
})
