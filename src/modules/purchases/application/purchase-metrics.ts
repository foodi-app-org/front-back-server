import { col, fn, Op } from 'sequelize'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { getTenantName } from '@shared/utils/tenant.utils'

import { SequelizeGoodsReceiptModel } from '../infrastructure/db/sequelize/models/sequelize-goods-receipt.models'
import { SequelizeSupplierCreditNoteModel } from '../infrastructure/db/sequelize/models/sequelize-supplier-credit-note.models'
import { SequelizeSupplierInvoiceModel } from '../infrastructure/db/sequelize/models/sequelize-supplier-invoice.models'
import { SequelizeSupplierPaymentModel } from '../infrastructure/db/sequelize/models/sequelize-supplier-payment.models'
import { PURCHASE_DATE_INDEXES,purchaseDateIndexName } from '../infrastructure/db/sequelize/purchase-date-indexes'
import { PurchaseReports } from './purchase-reports'

/** Totales de compras de UNA fecha contable (centavos). Facturas POSTED, notas crédito, recepciones POSTED y pagos POSTED. */
export interface PurchaseDay {
  date: string
  invoiceTotal: bigint
  invoiceTax: bigint
  creditTotal: bigint
  creditTax: bigint
  /** IVA descontable neto del día: facturas y gastos, menos notas crédito y anulaciones (`PurchaseReports.vatDeductible`). */
  vatDeductible: bigint
  received: bigint
  paid: bigint
  paidApplied: bigint
}

/** Puerto de lectura de las métricas de compras: acumulados por fecha contable, rango inclusivo YYYY-MM-DD. */
export interface PurchaseMetricsPort {
  daily: (from: string, to: string) => Promise<PurchaseDay[]>
}

type SumRow = Record<string, unknown>
const big = (value: unknown): bigint => BigInt(String(value ?? '0').split('.')[0])
const ensured = new Set<string>()

/**
 * Índices por fecha contable de compras: están en la DDL original (purchases-schema.ts); los comercios ya
 * creados los reciben aquí, al primer uso del proceso. `IF NOT EXISTS`: idempotente y barato.
 */
export async function ensurePurchaseDateIndexes (storeId: string): Promise<void> {
  const schema = getTenantName(storeId)

  if (ensured.has(schema)) return
  const sql = sequelizeSqlPort(storeId)

  for (const { table, suffix } of PURCHASE_DATE_INDEXES) {
    // Un comercio sin el módulo de compras migrado no tiene la tabla: se omite sin error.
    try {
      await sql.exec(`CREATE INDEX IF NOT EXISTS "${purchaseDateIndexName(schema, suffix)}" ON ${sql.table(table)} ("idStore", "accountingDate")`)
    } catch { return }
  }
  ensured.add(schema)
}

/** Adaptador Sequelize: modelos con `attributes` explícitos y SUM agrupado por fecha contable (sin recorrer documentos). */
export class SequelizePurchaseMetrics implements PurchaseMetricsPort {
  private readonly schema: string

  constructor (private readonly storeId: string) {
    this.schema = getTenantName(storeId)
  }

  async daily (from: string, to: string): Promise<PurchaseDay[]> {
    await ensurePurchaseDateIndexes(this.storeId)
    const between = { idStore: this.storeId, accountingDate: { [Op.between]: [from, to] } }
    const sum = (column: string, alias: string): [ReturnType<typeof fn>, string] => [fn('SUM', col(column)), alias]
    const group = ['accountingDate']
    const [invoices, notes, receipts, payments, vat] = await Promise.all([
      SequelizeSupplierInvoiceModel.schema(this.schema).findAll({
        attributes: ['accountingDate', sum('totalMinor', 'total'), sum('taxMinor', 'tax')],
        where: { ...between, status: 'POSTED' }, group, raw: true
      }) as unknown as Promise<SumRow[]>,
      SequelizeSupplierCreditNoteModel.schema(this.schema).findAll({
        attributes: ['accountingDate', sum('totalMinor', 'total'), sum('taxMinor', 'tax')],
        where: between, group, raw: true
      }) as unknown as Promise<SumRow[]>,
      SequelizeGoodsReceiptModel.schema(this.schema).findAll({
        attributes: ['accountingDate', sum('costMinor', 'cost')], where: { ...between, status: 'POSTED' }, group, raw: true
      }) as unknown as Promise<SumRow[]>,
      SequelizeSupplierPaymentModel.schema(this.schema).findAll({
        attributes: ['accountingDate', sum('amountMinor', 'amount'), sum('appliedMinor', 'applied')], where: { ...between, status: 'POSTED' }, group, raw: true
      }) as unknown as Promise<SumRow[]>,
      new PurchaseReports(this.storeId).vatDeductibleByDay(from, to)
    ])
    const days = new Map<string, PurchaseDay>()
    const day = (date: string): PurchaseDay => {
      const existing = days.get(date)

      if (existing) return existing
      const created: PurchaseDay = { date, invoiceTotal: 0n, invoiceTax: 0n, creditTotal: 0n, creditTax: 0n, vatDeductible: 0n, received: 0n, paid: 0n, paidApplied: 0n }

      days.set(date, created)

      return created
    }

    for (const row of invoices) { const d = day(String(row.accountingDate))

 d.invoiceTotal += big(row.total); d.invoiceTax += big(row.tax) }
    for (const row of notes) { const d = day(String(row.accountingDate))

 d.creditTotal += big(row.total); d.creditTax += big(row.tax) }
    for (const row of receipts) day(String(row.accountingDate)).received += big(row.cost)
    for (const row of payments) { const d = day(String(row.accountingDate))

 d.paid += big(row.amount); d.paidApplied += big(row.applied) }
    for (const [date, value] of vat) day(date).vatDeductible += value

    return [...days.values()]
  }
}
