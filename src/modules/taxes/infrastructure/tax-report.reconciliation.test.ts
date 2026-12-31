/** @jest-environment node */
/**
 * R3.03 (RPT-11): bolsa separada del INC y conciliación del reporte fiscal contra el movimiento
 * neto de 2408/2495 del diario (SQL real del diario sobre SQLite en memoria).
 */
import { randomUUID } from 'node:crypto'

import { QueryTypes, Sequelize } from 'sequelize'
import { conceptMovementsMinor } from '@modules/accounting/application/accounting-queries'
import { ensureAccountingSchema } from '@modules/accounting/infrastructure/accounting-schema'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { up as freezeTaxFamily } from '@modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261201165000-freeze-tax-family'

import {
 buildTaxReport, reconcileTaxReport, TAX_PAYABLE_FAMILIES, TAX_RECONCILIATION_EXPLANATION, TAX_RECONCILIATION_SHARED_ACCOUNT_WARNING, type TaxLedgerMovement, type TaxPayableConcept
} from '../domain/tax-report'
import {
 queryTaxReport, readTaxLedgerMovements, readTaxTimingRows,TAX_REPORT_TABLES
} from './tax-report.query'

// Conexión sqlite real en memoria: los modelos que importa tax-report.query necesitan define().
jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => {
  const { Sequelize: Real } = jest.requireActual('sequelize')
  const shared = new Real({ dialect: 'sqlite', storage: ':memory:', logging: false })

  return { __esModule: true, default: () => shared, connect: () => shared }
})

const T = 'tenant_store1'
// This fixture keeps the former table shapes: the projections are those tables themselves (ADR-P10).
const TABLES = {
  ...TAX_REPORT_TABLES,
  views: { orders: `(SELECT *, CAST(round((julianday("createdAt") - 2440587.5) * 86400000) AS INTEGER) AS "createdAtMs" FROM "${T}.orders_statuses")`, sold: `"${T}.product_models_sold"`, taxLines: `"${T}.sale_tax_lines"` }
}
const STORE = 'store1'
const sales = [
  { taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: '30000.00', tax: '5700.00', saleCount: 2 },
  { taxCode: 'INC_8', taxKind: 'PERCENT', rate: 8, base: '5000.00', tax: '400.00', saleCount: 1 },
  { taxCode: 'INC_BOLSA', taxKind: 'PER_UNIT', rate: 66, base: '0.00', tax: '132.00', saleCount: 1 }
]
const refunds = [{ taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: '3333.33', tax: '633.33' }]

describe('R3.03 bolsa separada del INC', () => {
  it('fila y total por familia BOLSA (DIAN 22) aparte del INC 8%', () => {
    const report = buildTaxReport({ from: '2026-11-01', to: '2026-11-30', sales, refunds })

    expect(report.rows.map(r => [r.taxCode, r.family, r.netTax])).toEqual([
      ['INC_8', 'INC', 400], ['INC_BOLSA', 'BOLSA', 132], ['IVA_19', 'IVA', 5066.67]
    ])
    expect(report.totals).toEqual({
      netBase: 31666.67,
      netTax: 5598.67,
      byFamily: [{ family: 'BOLSA', netTax: 132 }, { family: 'INC', netTax: 400 }, { family: 'IVA', netTax: 5066.67 }]
    })
  })
})

describe('R3.03 conciliación con contabilidad', () => {
  let db: Sequelize
  let tx: TransactionPort
  let entryNo = 0
  const concepts = Object.keys(TAX_PAYABLE_FAMILIES) as TaxPayableConcept[]
  const accountOf = async (concept: string): Promise<string> => (await db.query<{ accountId: string }>(
    `SELECT "accountId" FROM "${T}.accounting_mappings" WHERE "concept"=?`, { replacements: [concept], type: QueryTypes.SELECT }))[0].accountId
  /** Asiento con [concepto, débito¢, crédito¢]; la contrapartida no importa para el cuadre de impuestos. */
  const post = async (date: string, lines: Array<[string, number, number]>) => {
    entryNo += 1
    const id = `E${entryNo}`

    await db.query(`INSERT INTO "${T}.journal_entries" ("id","idStore","number","sourceType","sourceId","requestHash","accountingDate",
      "description","currency","status","createdBy","createdAt","postedAt") VALUES (?,?,?,'TEST',?,?,?,'t','COP','POSTED','u','x','x')`,
    { replacements: [id, STORE, entryNo, id, 'h'.repeat(64), date] })
    let lineNo = 0

    for (const [concept, debit, credit] of lines) {
      lineNo += 1
      await db.query(`INSERT INTO "${T}.journal_entry_lines" ("id","idStore","entryId","lineNo","accountId","debitMinor","creditMinor")
        VALUES (?,?,?,?,?,?,?)`, { replacements: [`${id}-${lineNo}`, STORE, id, lineNo, await accountOf(concept), debit, credit] })
    }
  }
  const ledger = async (): Promise<TaxLedgerMovement[]> =>
    (await conceptMovementsMinor(tx, STORE, concepts, { from: '2026-11-01', to: '2026-11-30' }))
      .map(row => ({ ...row, concept: row.concept as TaxPayableConcept }))

  beforeAll(async () => {
    db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    tx = {
      table: (name: string) => `"${T}.${name}"`,
      query: async (sql, params = {}) => await db.query(sql, { replacements: params, type: QueryTypes.SELECT }) as never,
      exec: async (sql, params = {}) => { await db.query(sql, { replacements: params }) },
      markCashChanged: () => undefined
    }
    await ensureAccountingSchema(tx, 'sqlite', T, randomUUID)
    // Ventas del mes (IVA 1.900 + 3.800, INC 400 + bolsa 132) y una devolución IVA 633,33; un asiento de diciembre fuera.
    await post('2026-11-10', [['COLLECTION_CASH', 1243200, 0], ['SALES_REVENUE', 0, 1000000], ['TAX_PAYABLE_VAT', 0, 190000], ['TAX_PAYABLE_INC', 0, 53200]])
    await post('2026-11-30', [['COLLECTION_CASH', 2380000, 0], ['SALES_REVENUE', 0, 2000000], ['TAX_PAYABLE_VAT', 0, 380000]])
    await post('2026-11-30', [['SALES_RETURNS', 333333, 0], ['TAX_PAYABLE_VAT', 63333, 0], ['COLLECTION_CASH', 0, 396666]])
    await post('2026-12-01', [['COLLECTION_CASH', 22600, 0], ['TAX_PAYABLE_VAT', 0, 3600], ['SALES_REVENUE', 0, 19000]])
  })
  afterAll(async () => { await db.close() })

  it('impuesto neto del reporte = movimiento neto de 2408 (IVA) y 2495 (INC + bolsas) del periodo', async () => {
    const movements = await ledger()

    expect(movements).toEqual([
      { concept: 'TAX_PAYABLE_INC', accountCode: '2495', netCreditMinor: 53200n },
      { concept: 'TAX_PAYABLE_VAT', accountCode: '2408', netCreditMinor: 506667n }
    ])
    const report = buildTaxReport({ from: '2026-11-01', to: '2026-11-30', sales, refunds })

    expect(reconcileTaxReport(report, movements)).toEqual({
      balanced: true,
      explanation: null,
      lines: [
        { concept: 'TAX_PAYABLE_VAT', accountCode: '2408', families: ['IVA'], reportNetTax: 5066.67, ledgerNetTax: 5066.67, difference: 0, timingAdjustment: null, unexplainedDifference: null },
        { concept: 'TAX_PAYABLE_INC', accountCode: '2495', families: ['INC', 'BOLSA'], reportNetTax: 532, ledgerNetTax: 532, difference: 0, timingAdjustment: null, unexplainedDifference: null }
      ],
      warning: null
    })
  })

  it('venta concluida sin pago contabilizado: diferencia por concepto con explicación', async () => {
    const report = buildTaxReport({
      from: '2026-11-01', to: '2026-11-30', refunds,
      sales: [...sales, { taxCode: 'IVA_19', taxKind: 'PERCENT', rate: 19, base: '1000.00', tax: '190.00', saleCount: 1 }]
    })
    const result = reconcileTaxReport(report, await ledger())

    expect(result.balanced).toBe(false)
    expect(result.explanation).toBe(TAX_RECONCILIATION_EXPLANATION)
    expect(result.lines.map(l => [l.concept, l.reportNetTax, l.ledgerNetTax, l.difference])).toEqual([
      ['TAX_PAYABLE_VAT', 5256.67, 5066.67, 190], ['TAX_PAYABLE_INC', 532, 532, 0]
    ])
  })

  it('sin asientos en el diario: todo el impuesto del reporte queda como diferencia', () => {
    const report = buildTaxReport({ from: 'a', to: 'b', sales: [sales[2]] })

    expect(reconcileTaxReport(report, []).lines).toEqual([
      expect.objectContaining({ concept: 'TAX_PAYABLE_VAT', accountCode: null, reportNetTax: 0, ledgerNetTax: 0, difference: 0 }),
      expect.objectContaining({ concept: 'TAX_PAYABLE_INC', accountCode: null, reportNetTax: 132, ledgerNetTax: 0, difference: 132 })
    ])
  })
})

describe('H6 venta y pago en periodos distintos / C4 cuenta compartida (SQLite real)', () => {
  let db: Sequelize
  let tx: TransactionPort
  const q = (sql: string, replacements: unknown[] = []) => db.query(sql, { replacements })

  beforeAll(async () => {
    db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    tx = {
      table: (name: string) => `"${T}.${name}"`,
      query: async (sql, params = {}) => await db.query(sql, { replacements: params, type: QueryTypes.SELECT }) as never,
      exec: async (sql, params = {}) => { await db.query(sql, { replacements: params }) },
      markCashChanged: () => undefined
    }
    await ensureAccountingSchema(tx, 'sqlite', T, randomUUID)
    await q(`CREATE TABLE "${T}.order_status_types" ("idStatus" TEXT, "state" INTEGER)`)
    await q(`CREATE TABLE "${T}.orders_statuses" ("stPId" TEXT, "idStatus" TEXT, "createdAt" TEXT)`)
    await q(`CREATE TABLE "${T}.sale_tax_lines" ("idStore" TEXT, "saleId" TEXT, "taxCode" TEXT, "taxKind" TEXT, "rate" REAL, "base" REAL, "tax" REAL)`)
    await q(`CREATE TABLE "${T}.sale_payments" ("idStore" TEXT, "saleId" TEXT, "direction" TEXT, "status" TEXT, "confirmedAt" TEXT)`)
    await q(`CREATE TABLE "${T}.sale_refunds" ("id" TEXT, "idStore" TEXT, "saleId" TEXT, "status" TEXT, "taxEngineVersion" INTEGER, "confirmedAt" TEXT)`)
    await q(`CREATE TABLE "${T}.sale_refund_items" ("refundId" TEXT, "idStore" TEXT, "taxCode" TEXT, "taxRate" REAL, "taxBaseMinor" INTEGER, "taxAmountMinor" INTEGER)`)
    await q(`INSERT INTO "${T}.order_status_types" VALUES ('ST4', 4)`)
    // Venta del 31-oct 23:50 (Bogotá) con IVA 1.900, cobrada el 1-nov 00:10 (Bogotá).
    await q(`INSERT INTO "${T}.orders_statuses" VALUES ('S1', 'ST4', '2026-11-01 04:50:00.000 +00:00')`)
    await q(`INSERT INTO "${T}.sale_tax_lines" VALUES (?, 'S1', 'IVA_19', 'PERCENT', 19, 10000, 1900)`, [STORE])
    await q(`INSERT INTO "${T}.sale_payments" VALUES (?, 'S1', 'COLLECTION', 'CONFIRMED', '2026-11-01T05:10:00.000Z')`, [STORE])
    // Asiento del cobro: accountingDate = businessDate(confirmedAt) = 2026-11-01.
    const vat = (await db.query<{ accountId: string }>(`SELECT "accountId" FROM "${T}.accounting_mappings" WHERE "concept"='TAX_PAYABLE_VAT'`, { type: QueryTypes.SELECT }))[0].accountId

    await q(`INSERT INTO "${T}.journal_entries" ("id","idStore","number","sourceType","sourceId","requestHash","accountingDate",
      "description","currency","status","createdBy","createdAt","postedAt") VALUES ('P1',?,1,'SALE_PAYMENT','P1',?,'2026-11-01','t','COP','POSTED','u','x','x')`, [STORE, 'h'.repeat(64)])
    await q(`INSERT INTO "${T}.journal_entry_lines" ("id","idStore","entryId","lineNo","accountId","debitMinor","creditMinor") VALUES ('P1-1',?,'P1',1,?,0,190000)`, [STORE, vat])
    // R9.06: columnas congeladas aditivas; las filas sembradas quedan en null (ventas anteriores → catálogo).
    await freezeTaxFamily(db.getQueryInterface(), T)
  })
  afterAll(async () => { await db.close() })

  const reconcile = async (from: string, to: string) => {
    const report = await queryTaxReport(db, T, STORE, from, to, TABLES)

    return reconcileTaxReport(report, await readTaxLedgerMovements(tx, STORE, from, to), await readTaxTimingRows(tx, STORE, from, to, TABLES))
  }

  it('octubre: reporte 1.900 / diario 0 explicado por el cobro en noviembre', async () => {
    const result = await reconcile('2026-10-01', '2026-10-31')

    expect(result.explanation).toBe(TAX_RECONCILIATION_EXPLANATION)
    expect(result.explanation).toMatch(/cobradas en otro periodo/)
    expect(result.lines.map(l => [l.concept, l.reportNetTax, l.ledgerNetTax, l.difference, l.timingAdjustment, l.unexplainedDifference])).toEqual([
      ['TAX_PAYABLE_VAT', 1900, 0, 1900, 1900, 0], ['TAX_PAYABLE_INC', 0, 0, 0, 0, 0]
    ])
  })

  it('noviembre: reporte 0 / diario 1.900 explicado por la venta de octubre', async () => {
    const result = await reconcile('2026-11-01', '2026-11-30')

    expect(result.lines.map(l => [l.concept, l.reportNetTax, l.ledgerNetTax, l.difference, l.timingAdjustment, l.unexplainedDifference])).toEqual([
      ['TAX_PAYABLE_VAT', 0, 1900, -1900, -1900, 0], ['TAX_PAYABLE_INC', 0, 0, 0, 0, 0]
    ])
  })

  it('octubre-noviembre: venta y cobro dentro del periodo, sin ajuste', async () => {
    const result = await reconcile('2026-10-01', '2026-11-30')

    expect(result.balanced).toBe(true)
    expect(result.lines[0]).toMatchObject({ difference: 0, timingAdjustment: 0, unexplainedDifference: 0 })
  })

  it('H7: domicilio pagado y anulado (venta RECHAZADA + devolución completa) no resta IVA y concilia en 0', async () => {
    await q(`INSERT INTO "${T}.order_status_types" VALUES ('ST5', 5)`)
    // Venta de $119.000 (IVA $19.000) del 10-dic, cobrada y anulada el mismo día: queda RECHAZADA.
    await q(`INSERT INTO "${T}.orders_statuses" VALUES ('S2', 'ST5', '2026-12-10 15:00:00.000 +00:00')`)
    await q(`INSERT INTO "${T}.sale_tax_lines" ("idStore","saleId","taxCode","taxKind","rate","base","tax") VALUES (?, 'S2', 'IVA_19', 'PERCENT', 19, 100000, 19000)`, [STORE])
    await q(`INSERT INTO "${T}.sale_payments" VALUES (?, 'S2', 'COLLECTION', 'CONFIRMED', '2026-12-10T15:05:00.000Z')`, [STORE])
    await q(`INSERT INTO "${T}.sale_refunds" VALUES ('R2', ?, 'S2', 'COMPLETED', 1, '2026-12-10T16:00:00.000Z')`, [STORE])
    await q(`INSERT INTO "${T}.sale_refund_items" VALUES ('R2', ?, 'IVA_19', 19, 10000000, 1900000)`, [STORE])
    // Diario: el cobro acredita 2408 y la devolución lo debita.
    const vat = (await db.query<{ accountId: string }>(`SELECT "accountId" FROM "${T}.accounting_mappings" WHERE "concept"='TAX_PAYABLE_VAT'`, { type: QueryTypes.SELECT }))[0].accountId

    for (const [id, n, debit, credit] of [['P2', 2, 0, 1900000], ['R2', 3, 1900000, 0]] as const) {
      await q(`INSERT INTO "${T}.journal_entries" ("id","idStore","number","sourceType","sourceId","requestHash","accountingDate",
        "description","currency","status","createdBy","createdAt","postedAt") VALUES (?,?,?,'TEST',?,?,'2026-12-10','t','COP','POSTED','u','x','x')`, [id, STORE, n, id, 'h'.repeat(64)])
      await q(`INSERT INTO "${T}.journal_entry_lines" ("id","idStore","entryId","lineNo","accountId","debitMinor","creditMinor") VALUES (?,?,?,1,?,?,?)`, [`${id}-1`, STORE, id, vat, debit, credit])
    }
    const report = await queryTaxReport(db, T, STORE, '2026-12-01', '2026-12-31', TABLES)

    expect(report.rows).toEqual([])
    expect(report.totals.netTax).toBe(0)
    const result = await reconcile('2026-12-01', '2026-12-31')

    expect(result.balanced).toBe(true)
    expect(result.lines.map(l => [l.concept, l.reportNetTax, l.ledgerNetTax, l.difference, l.timingAdjustment, l.unexplainedDifference])).toEqual([
      ['TAX_PAYABLE_VAT', 0, 0, 0, 0, 0], ['TAX_PAYABLE_INC', 0, 0, 0, 0, 0]
    ])
  })

  it('C4: IVA e INC en la misma cuenta → advertencia; cuentas distintas → sin advertencia', async () => {
    expect((await reconcile('2026-11-01', '2026-11-30')).warning).toBeNull()
    await q(`UPDATE "${T}.accounting_mappings" SET "accountId"=(SELECT "accountId" FROM "${T}.accounting_mappings" WHERE "concept"='TAX_PAYABLE_VAT') WHERE "concept"='TAX_PAYABLE_INC'`)
    const result = await reconcile('2026-11-01', '2026-11-30')

    expect(result.lines.map(l => [l.accountCode, l.ledgerNetTax])).toEqual([['2408', 1900], ['2408', 1900]])
    expect(result.warning).toBe(TAX_RECONCILIATION_SHARED_ACCOUNT_WARNING)
  })
})
