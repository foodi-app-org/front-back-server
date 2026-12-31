/** @jest-environment node */
/**
 * TAX-2.7: SQL real del reporte fiscal sobre SQLite en memoria (misma convención de tablas
 * `"tenant.tabla"` que report-data.integration.test.ts) + autorización.
 */
import { up as freezeTaxFamily } from '@modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261201165000-freeze-tax-family'
import { getMembership } from '@shared/infrastructure/authorization/access-resolver'
import { enforcePolicy, requirePermission } from '@shared/infrastructure/authorization/authorize'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'
import { Sequelize } from 'sequelize'

import { buildTaxReport, taxReportDays } from '../domain/tax-report'
import { queryTaxReport, taxReportRange } from './tax-report.query'

jest.mock('@shared/infrastructure/authorization/access-resolver', () => ({
  ...jest.requireActual('@shared/infrastructure/authorization/access-resolver'),
  getMembership: jest.fn()
}))

const T = 'tenant_store1'
const TABLES = {
  STATUS_ORDER_MODEL: 'orders_statuses', ORDER_STATUS_TYPE_MODEL: 'orders_statuses_types', SALE_TAX_LINE_MODEL: 'sale_tax_lines',
  SALE_REFUNDS_MODEL: 'sale_refunds', SALE_REFUND_ITEMS_MODEL: 'sale_refund_items'
}
let db: Sequelize
const stored = (iso: string) => `${iso.replace('T', ' ').replace('Z', '')} +00:00`

beforeAll(async () => {
  db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
  await db.query(`CREATE TABLE "${T}.orders_statuses_types" ("idStatus" TEXT PRIMARY KEY, "state" INTEGER)`)
  await db.query(`CREATE TABLE "${T}.orders_statuses" ("stPId" TEXT PRIMARY KEY, "idStatus" TEXT, "createdAt" TEXT)`)
  await db.query(`CREATE TABLE "${T}.sale_tax_lines" ("id" TEXT PRIMARY KEY, "idStore" TEXT, "saleId" TEXT, "pCodeRef" TEXT,
    "taxCode" TEXT, "taxKind" TEXT, "rate" REAL, "base" REAL, "tax" REAL, "lineCount" INTEGER, "createdAt" TEXT)`)
  await db.query(`INSERT INTO "${T}.orders_statuses_types" VALUES ('concluded', 4), ('annulled', 5)`)
  const sales: Array<[string, string, string]> = [
    ['S1', 'concluded', '2026-11-10T15:00:00.000Z'],
    // 30-nov 23:00 en Bogotá = 1-dic 04:00 UTC: dentro del rango civil.
    ['S2', 'concluded', '2026-12-01T04:00:00.000Z'],
    // 1-dic 01:00 en Bogotá: fuera del rango.
    ['S3', 'concluded', '2026-12-01T06:00:00.000Z'],
    ['S4', 'annulled', '2026-11-15T15:00:00.000Z'],
    ['S5', 'concluded', '2026-11-12T15:00:00.000Z']
  ]

  for (const [id, status, at] of sales) {
    await db.query(`INSERT INTO "${T}.orders_statuses" VALUES (?, ?, ?)`, { replacements: [id, status, stored(at)] })
  }
  const lines: Array<[string, string, string, string, number, number, number]> = [
    ['L1', 'store1', 'S1', 'IVA_19', 19, 10000, 1900],
    ['L2', 'store1', 'S1', 'INC_8', 8, 5000, 400],
    ['L3', 'store1', 'S2', 'IVA_19', 19, 20000, 3800],
    ['L4', 'store1', 'S3', 'IVA_19', 19, 1000, 190],
    ['L5', 'store1', 'S4', 'IVA_19', 19, 50000, 9500],
    ['L6', 'other', 'S5', 'IVA_19', 19, 7000, 1330]
  ]

  for (const [id, store, sale, code, rate, base, tax] of lines) {
    await db.query(`INSERT INTO "${T}.sale_tax_lines" VALUES (?, ?, ?, 'REF', ?, 'PERCENT', ?, ?, ?, 1, '2026-11-10')`,
      { replacements: [id, store, sale, code, rate, base, tax] })
  }
  await db.query(`CREATE TABLE "${T}.sale_refunds" ("id" TEXT PRIMARY KEY, "idStore" TEXT, "saleId" TEXT, "status" TEXT,
    "taxEngineVersion" INTEGER, "confirmedAt" TEXT)`)
  await db.query(`CREATE TABLE "${T}.sale_refund_items" ("id" TEXT PRIMARY KEY, "idStore" TEXT, "refundId" TEXT,
    "taxCode" TEXT, "taxRate" REAL, "taxBaseMinor" INTEGER, "taxAmountMinor" INTEGER)`)
  // [id, tienda, estado, versión, confirmedAt (ISO), base¢, impuesto¢]
  const refunds: Array<[string, string, string, number | null, string, number, number]> = [
    // 1/3 de S1 (IVA_19 11.900 = 10.000 + 1.900), 30-nov 22:00 en Bogotá: dentro.
    ['R1', 'store1', 'COMPLETED', 1, '2026-12-01T03:00:00.000Z', 333333, 63333],
    ['R2', 'store1', 'COMPLETED', 1, '2026-12-01T06:00:00.000Z', 100000, 19000],
    ['R3', 'other', 'COMPLETED', 1, '2026-11-20T15:00:00.000Z', 500000, 95000],
    ['R4', 'store1', 'CANCELLED', 1, '2026-11-20T15:00:00.000Z', 200000, 38000],
    ['R5', 'store1', 'COMPLETED', null, '2026-11-20T15:00:00.000Z', 300000, 57000]
  ]

  for (const [id, store, status, version, at, base, tax] of refunds) {
    await db.query(`INSERT INTO "${T}.sale_refunds" VALUES (?, ?, 'S1', ?, ?, ?)`, { replacements: [id, store, status, version, at] })
    await db.query(`INSERT INTO "${T}.sale_refund_items" VALUES (?, ?, ?, 'IVA_19', 19, ?, ?)`, { replacements: [`I${id}`, store, id, base, tax] })
  }
  // R9.06: columnas congeladas aditivas; las filas sembradas quedan en null (ventas anteriores → catálogo).
  await freezeTaxFamily(db.getQueryInterface(), T)
})

afterAll(async () => { await db.close() })

describe('TAX-2.7 reporte fiscal (SQL real)', () => {
  it('2 tarifas; resta devoluciones efectivas del rango; excluye fuera de rango, anuladas/canceladas, sin versión y otra tienda', async () => {
    const report = await queryTaxReport(db, T, 'store1', '2026-11-01', '2026-11-30', TABLES)

    expect(report.rows).toEqual([
      { taxCode: 'INC_8', label: 'Impuesto al consumo 8%', family: 'INC', kind: 'PERCENT', rate: 8, salesBase: 5000, salesTax: 400, refundBase: 0, refundTax: 0, netBase: 5000, netTax: 400, saleCount: 1 },
      { taxCode: 'IVA_19', label: 'IVA 19%', family: 'IVA', kind: 'PERCENT', rate: 19, salesBase: 30000, salesTax: 5700, refundBase: 3333.33, refundTax: 633.33, netBase: 26666.67, netTax: 5066.67, saleCount: 2 }
    ])
    expect(report.totals).toEqual({ netBase: 31666.67, netTax: 5466.67, byFamily: [{ family: 'INC', netTax: 400 }, { family: 'IVA', netTax: 5066.67 }] })
    expect(report).toMatchObject({ from: '2026-11-01', to: '2026-11-30', refundsIncluded: true })
  })

  it('devolución en otro mes cuenta en su periodo aunque la venta no esté en él', async () => {
    const report = await queryTaxReport(db, T, 'store1', '2026-12-01', '2026-12-31', TABLES)

    expect(report.rows).toEqual([expect.objectContaining({ taxCode: 'IVA_19', salesBase: 1000, refundBase: 1000, netBase: 0, netTax: 0 })])
  })

  it('rango semiabierto en UTC a partir de días civiles de Bogotá', () => {
    expect(taxReportRange('2026-11-01', '2026-11-30')).toEqual({
      startAt: '2026-11-01 05:00:00.000 +00:00', endAt: '2026-12-01 05:00:00.000 +00:00'
    })
    expect(taxReportDays(new Date('2026-11-01T04:59:00Z'), new Date('2026-12-01T04:59:00Z')))
      .toEqual({ fromDate: '2026-10-31', toDate: '2026-11-30' })
    expect(() => taxReportDays(new Date('2026-11-02T12:00:00Z'), new Date('2026-11-01T12:00:00Z'))).toThrow('anterior')
    expect(() => taxReportDays(new Date('x'), new Date())).toThrow('inválido')
  })

  it('las devoluciones (cuando existan) restan por tarifa', () => {
    const report = buildTaxReport({
      from: 'a', to: 'b',
      sales: [{ taxCode: 'IVA_19', taxKind: 'PERCENT', rate: '19.0000', base: '10000.10', tax: '1900.02', saleCount: '3' }],
      refunds: [{ taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: 1000.05, tax: 190.01 }]
    })

    expect(report.rows[0]).toMatchObject({ salesBase: 10000.1, refundBase: 1000.05, netBase: 9000.05, netTax: 1710.01, saleCount: 3 })
    expect(report.refundsIncluded).toBe(true)
  })
})

describe('TAX-2.7 autorización', () => {
  const membership = (permissions: Record<string, string[]>) => ({
    idStore: 'store1', userId: 'u1', isOwner: false, eId: 'e1', role: { idRole: 'r', name: 'Cajero' }, permissions
  })
  const context = () => ({ User: { id: 'u1' }, restaurant: 'store1' }) as never

  it('reutiliza la política de reportes contables (finance.read)', () => {
    expect(QUERY_POLICIES.taxReport).toEqual(QUERY_POLICIES.trialBalance)
  })

  it('sin finance.read: FORBIDDEN; con finance.read: permitido', async () => {
    const mocked = getMembership as jest.MockedFunction<typeof getMembership>

    mocked.mockResolvedValueOnce(membership({ orders: ['read'], reports: ['read'] }) as never)
    await expect(enforcePolicy(QUERY_POLICIES.taxReport, context())).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
    mocked.mockResolvedValueOnce(membership({ finance: ['read'] }) as never)
    await expect(enforcePolicy(QUERY_POLICIES.taxReport, context())).resolves.toBeUndefined()
  })

  it('el resolver re-verifica el permiso aunque la política no haya corrido', () => {
    expect(() => requirePermission({ access: membership({ orders: ['read'] }) } as never, 'finance', 'read')).toThrow('No tienes permiso')
  })
})
