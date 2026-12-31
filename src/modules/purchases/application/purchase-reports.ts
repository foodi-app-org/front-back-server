import { isIsoDate } from '@modules/third_parties/domain/third-party'
import { formatMinor } from 'exact-cart-totals'
import { Op, QueryTypes, type WhereOptions } from 'sequelize'

/** Neto del día o del periodo: un día solo con notas crédito es negativo y formatMinor no acepta signo. */
const signedMinor = (value: bigint): string => value < 0n ? `-${formatMinor(-value)}` : formatMinor(value)

import { SequelizeExpenseLineModel, SequelizeExpenseModel } from '@modules/expenses/infrastructure/db/sequelize/models/sequelize-expense.models'
import { sequelizeStockHistoryProbe, tableHasColumns } from '@modules/stock/infrastructure/stock-history-source'
import { TAX_CATALOG, type TaxCode } from '@modules/taxes/domain/tax-catalog'
import { SequelizeThirdPartyModel } from '@modules/third_parties/infrastructure/db/sequelize/models/sequelize-third-party.model'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import type { InventoryUnitType } from '../domain/purchase-order'
import { purchaseFail } from '../domain/purchase-order'
import { SequelizeGoodsReceiptLineModel, SequelizeGoodsReceiptModel } from '../infrastructure/db/sequelize/models/sequelize-goods-receipt.models'
import { SequelizeSupplierCreditNoteModel } from '../infrastructure/db/sequelize/models/sequelize-supplier-credit-note.models'
import { SequelizeSupplierInvoiceLineModel, SequelizeSupplierInvoiceModel } from '../infrastructure/db/sequelize/models/sequelize-supplier-invoice.models'
import { SequelizePurchaseOrderRepository } from '../infrastructure/repositories/sequelize-purchase-order.repository'

type Row = Record<string, unknown>
export interface PurchaseTrendPoint { date: string, purchases: string, credits: string, net: string }
export type ReportRow = Record<string, string | number>
const big = (value: unknown): bigint => BigInt(String(value ?? '0'))
const pesos = (value: bigint): number => Number(formatMinor(value))
const signedPesos = (value: bigint): number => Number(signedMinor(value))

interface VatGroup { base: bigint, tax: bigint, deductible: bigint, nonRecoverable: bigint }
/** Documento que mueve el IVA del periodo: +1 por su registro y −1 por su anulación. */
interface VatDocument { id: string, sign: 1n | -1n, date: string, deductible: bigint }

const EXPENSE_TAX_CODES: readonly TaxCode[] = ['IVA_19', 'IVA_5', 'INC_8']
/** Un gasto guarda base e impuesto, no la tarifa: se reconoce la que los explica, con 1 peso de tolerancia por redondeo. */
const expenseTaxCode = (base: bigint, tax: bigint): string => {
  if (tax === 0n) return 'SIN_IMPUESTO'
  const distance = (code: TaxCode): bigint => {
    const diff = tax * 100n - base * BigInt(TAX_CATALOG[code].rates[0].rate ?? 0)

    return diff < 0n ? -diff : diff
  }
  const code = EXPENSE_TAX_CODES.reduce((best, candidate) => distance(candidate) < distance(best) ? candidate : best)

  return distance(code) <= 100n * 100n ? code : 'OTRA_TARIFA'
}
const DOC_KIND_LABELS: Record<string, string> = {
  ELECTRONIC_INVOICE: 'Factura electrónica',
  SUPPORT_DOCUMENT: 'Documento soporte',
  EQUIVALENT_DOCUMENT: 'Documento equivalente',
  POS_TICKET: 'Tiquete POS'
}

/** Reportes de compras (roadmap 07 F14). Fechas contables YYYY-MM-DD inclusivas. Sin tablas (antes de la migración) → vacío. */
export class PurchaseReports {
  private readonly schema: string

  constructor (private readonly storeId: string) {
    this.schema = getTenantName(storeId)
  }

  async ready (): Promise<boolean> {
    return await tableHasColumns(sequelizeStockHistoryProbe(connect(), this.schema), 'supplier_invoices', ['creditedMinor'])
  }

  private async supplierNames (ids: readonly string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map()
    const rows = await SequelizeThirdPartyModel.schema(this.schema).findAll({ attributes: ['id', 'name'], where: { id: { [Op.in]: [...new Set(ids)] } }, raw: true }) as unknown as Row[]

    return new Map(rows.map(row => [String(row.id), String(row.name)]))
  }

  /** Serie diaria exacta: facturas menos notas crédito por fecha contable. */
  async trend (from: string, to: string, thirdPartyId?: string | null) {
    if (!isIsoDate(from) || !isIsoDate(to) || to < from || Date.parse(to) - Date.parse(from) > 366 * 86400000) purchaseFail('PURCHASE_REPORT_RANGE_INVALID', 'Selecciona un periodo válido de hasta 366 días')
    const where = { idStore: this.storeId, accountingDate: { [Op.between]: [from, to] }, ...(thirdPartyId ? { thirdPartyId } : {}) }
    // Las facturas anuladas no forman parte de la serie operativa.
    const posted = await SequelizeSupplierInvoiceModel.schema(this.schema).findAll({ attributes: ['accountingDate', 'totalMinor'], where: { ...where, status: 'POSTED' }, raw: true }) as unknown as Row[]
    const credits = await SequelizeSupplierCreditNoteModel.schema(this.schema).findAll({ attributes: ['accountingDate', 'totalMinor'], where, raw: true }) as unknown as Row[]
    const byDay = new Map<string, { purchases: bigint, credits: bigint }>()
    const add = (rows: Row[], field: 'purchases' | 'credits') => { for (const row of rows) {
      const day = String(row.accountingDate)
      const bucket = byDay.get(day) ?? { purchases: 0n, credits: 0n }

      bucket[field] += big(row.totalMinor)
      byDay.set(day, bucket)
    } }

    add(posted, 'purchases'); add(credits, 'credits')
    let total = 0n
    let purchasesTotal = 0n
    let creditsTotal = 0n
    const items: PurchaseTrendPoint[] = []

    for (let at = Date.parse(from+'T12:00:00Z'); at <= Date.parse(to+'T12:00:00Z'); at += 86400000) {
      const date = new Date(at).toISOString().slice(0, 10)
      const row = byDay.get(date) ?? { purchases: 0n, credits: 0n }
      const net = row.purchases - row.credits

      total += net
      purchasesTotal += row.purchases
      creditsTotal += row.credits
      items.push({ date, purchases: formatMinor(row.purchases), credits: formatMinor(row.credits), net: signedMinor(net) })
    }

    return { items, total: signedMinor(total), purchases: formatMinor(purchasesTotal), credits: formatMinor(creditsTotal) }
  }

  /** Facturas de proveedor del periodo con su saldo. */
  async purchasesList (from: string, to: string, thirdPartyIds: string[] = []): Promise<ReportRow[]> {
    const rows = await SequelizeSupplierInvoiceModel.schema(this.schema).findAll({
      attributes: ['number', 'thirdPartyId', 'docKind', 'docPrefix', 'docNumber', 'dueDate', 'accountingDate', 'status', 'subtotalMinor', 'taxMinor', 'deductibleMinor', 'totalMinor', 'paidMinor', 'creditedMinor'],
      where: { idStore: this.storeId, ...(thirdPartyIds.length ? { thirdPartyId: { [Op.in]: thirdPartyIds } } : {}), accountingDate: { [Op.between]: [from, to] } }, order: [['accountingDate', 'ASC'], ['number', 'ASC']], raw: true
    }) as unknown as Row[]
    const names = await this.supplierNames(rows.map(row => String(row.thirdPartyId)))

    return rows.map(row => {
      const voided = row.status === 'VOIDED'
      const total = big(row.totalMinor)

      return {
        date: String(row.accountingDate),
        number: Number(row.number),
        supplier: names.get(String(row.thirdPartyId)) ?? '',
        document: `${DOC_KIND_LABELS[String(row.docKind)] ?? String(row.docKind)} ${String(row.docPrefix ?? '')}${String(row.docNumber)}`.trim(),
        status: voided ? 'Anulada' : 'Contabilizada',
        dueDate: String(row.dueDate),
        subtotal: pesos(big(row.subtotalMinor)),
        tax: pesos(big(row.taxMinor)),
        deductible: pesos(big(row.deductibleMinor)),
        total: pesos(total),
        balance: voided ? 0 : pesos(total - big(row.paidMinor) - big(row.creditedMinor))
      }
    })
  }

  /**
   * Anulaciones por documento, con la fecha contable de su asiento de reverso (en la que se mueve 240810).
   * SQL plano: el diario no tiene modelo Sequelize.
   */
  private async voidDates (prefix: 'invoice-void:' | 'expense-void:'): Promise<Map<string, string>> {
    if (!await tableHasColumns(sequelizeStockHistoryProbe(connect(), this.schema), 'journal_entries', ['sourceId'])) return new Map()
    const table = connect().getDialect() === 'sqlite' ? `\`${this.schema}.journal_entries\`` : `"${this.schema}"."journal_entries"`
    const rows = await connect().query<{ sourceId: string, accountingDate: string }>(
      `SELECT "sourceId", "accountingDate" FROM ${table} WHERE "idStore" = :store AND "sourceType" = 'REVERSAL' AND "sourceId" LIKE :prefix`,
      { type: QueryTypes.SELECT, replacements: { store: this.storeId, prefix: `${prefix}%` } })

    return new Map(rows.map(row => [row.sourceId.slice(prefix.length), String(row.accountingDate)]))
  }

  /**
   * Registro en su fecha contable y anulación en la de su reverso, como el diario. Un documento anulado sin asiento
   * de reverso no pasó por el diario (contabilidad aún no habilitada): no cuenta en ningún periodo.
   */
  private vatDocuments (rows: Row[], voids: ReadonlyMap<string, string>, from: string, to: string): VatDocument[] {
    const inRange = (date: string): boolean => date >= from && date <= to

    return rows.flatMap(row => {
      const id = String(row.id)
      const voided = row.status === 'VOIDED'
      const voidDate = voids.get(id)
      const deductible = big(row.deductibleMinor)

      if (voided && voidDate === undefined) return []

      return [
        ...(inRange(String(row.accountingDate)) ? [{ id, sign: 1n as const, date: String(row.accountingDate), deductible }] : []),
        ...(voided && voidDate !== undefined && inRange(voidDate) ? [{ id, sign: -1n as const, date: voidDate, deductible }] : [])
      ]
    })
  }

  /** Registrados en el periodo, o anulados en él aunque sean de otro periodo. */
  private touched (voids: ReadonlyMap<string, string>, supplier: WhereOptions, from: string, to: string): WhereOptions {
    return {
      idStore: this.storeId, ...supplier,
      [Op.or]: [{ accountingDate: { [Op.between]: [from, to] } }, { id: { [Op.in]: [...voids].filter(([, date]) => date >= from && date <= to).map(([id]) => id) } }]
    }
  }

  private async vatInvoices (from: string, to: string, supplier: WhereOptions = {}): Promise<VatDocument[]> {
    const voids = await this.voidDates('invoice-void:')

    return this.vatDocuments(await SequelizeSupplierInvoiceModel.schema(this.schema).findAll({
      attributes: ['id', 'status', 'accountingDate', 'deductibleMinor'], where: this.touched(voids, supplier, from, to), raw: true
    }) as unknown as Row[], voids, from, to)
  }

  private async vatExpenses (from: string, to: string, supplier: WhereOptions = {}): Promise<VatDocument[]> {
    // Las tablas de gastos se crean con el primer gasto: un comercio sin ellas no tiene gastos.
    if (!await tableHasColumns(sequelizeStockHistoryProbe(connect(), this.schema), 'expenses', ['deductibleMinor'])) return []
    const voids = await this.voidDates('expense-void:')

    return this.vatDocuments(await SequelizeExpenseModel.schema(this.schema).findAll({
      attributes: ['id', 'status', 'accountingDate', 'deductibleMinor'], where: this.touched(voids, supplier, from, to), raw: true
    }) as unknown as Row[], voids, from, to)
  }

  /** IVA descontable neto por fecha contable, en centavos: el mismo total de `vatDeductible`, repartido por día. */
  async vatDeductibleByDay (from: string, to: string): Promise<Map<string, bigint>> {
    const days = new Map<string, bigint>()
    const add = (date: string, value: bigint): void => { days.set(date, (days.get(date) ?? 0n) + value) }

    for (const { date, sign, deductible } of [...await this.vatInvoices(from, to), ...await this.vatExpenses(from, to)]) add(date, sign * deductible)
    const credits = await SequelizeSupplierCreditNoteModel.schema(this.schema).findAll({
      attributes: ['accountingDate', 'deductibleMinor'], where: { idStore: this.storeId, accountingDate: { [Op.between]: [from, to] } }, raw: true
    }) as unknown as Row[]

    for (const credit of credits) add(String(credit.accountingDate), -big(credit.deductibleMinor))

    return days
  }

  /**
   * IVA descontable del periodo por tarifa y motivo: facturas y gastos, menos notas crédito y anulaciones (cada una en
   * la fecha de su asiento). La suma de `deductible` es el movimiento de 240810 del periodo.
   */
  async vatDeductible (from: string, to: string, thirdPartyIds: string[] = []): Promise<ReportRow[]> {
    const supplier = thirdPartyIds.length ? { thirdPartyId: { [Op.in]: thirdPartyIds } } : {}
    const groups = new Map<string, VatGroup>()
    const add = (documents: VatDocument[], lines: Row[], owner: string, keyOf: (line: Row, sign: bigint) => string): void => {
      const byOwner = new Map<string, Row[]>()

      for (const line of lines) byOwner.set(String(line[owner]), [...(byOwner.get(String(line[owner])) ?? []), line])
      for (const { id, sign } of documents) {
        for (const line of byOwner.get(id) ?? []) {
          const key = keyOf(line, sign)
          const group = groups.get(key) ?? { base: 0n, tax: 0n, deductible: 0n, nonRecoverable: 0n }

          group.base += sign * big(line.baseMinor)
          group.tax += sign * big(line.taxMinor)
          group.deductible += sign * big(line.deductibleMinor)
          group.nonRecoverable += sign * big(line.nonRecoverableMinor)
          groups.set(key, group)
        }
      }
    }
    const invoices = await this.vatInvoices(from, to, supplier)

    if (invoices.length) {
      const lines = await SequelizeSupplierInvoiceLineModel.schema(this.schema).findAll({
        attributes: ['invoiceId', 'taxCode', 'deductReason', 'baseMinor', 'taxMinor', 'deductibleMinor', 'nonRecoverableMinor'],
        where: { invoiceId: { [Op.in]: invoices.map(row => row.id) } }, raw: true
      }) as unknown as Row[]

      add(invoices, lines, 'invoiceId', (line, sign) => `${String(line.taxCode ?? 'SIN_IMPUESTO')}|${sign < 0n ? 'Anulación de facturas' : String(line.deductReason)}`)
    }

    const expenses = await this.vatExpenses(from, to, supplier)

    if (expenses.length) {
      const lines = await SequelizeExpenseLineModel.schema(this.schema).findAll({
        attributes: ['expenseId', 'baseMinor', 'taxMinor', 'deductibleMinor', 'nonRecoverableMinor'],
        where: { expenseId: { [Op.in]: expenses.map(row => row.id) } }, raw: true
      }) as unknown as Row[]

      add(expenses, lines, 'expenseId', (line, sign) => `${expenseTaxCode(big(line.baseMinor), big(line.taxMinor))}|${sign < 0n ? 'Anulación de gastos' : 'Gastos'}`)
    }

    const rows: ReportRow[] = [...groups.entries()].map(([key, group]) => {
      const [taxCode, reason] = key.split('|')

      return { taxCode, reason, base: signedPesos(group.base), tax: signedPesos(group.tax), deductible: signedPesos(group.deductible), nonRecoverable: signedPesos(group.nonRecoverable) }
    })
    // Una nota crédito no se anula, y una factura con notas tampoco: solo cuentan en su fecha contable.
    const credits = await SequelizeSupplierCreditNoteModel.schema(this.schema).findAll({
      attributes: ['baseMinor', 'taxMinor', 'deductibleMinor'], where: { idStore: this.storeId, ...supplier, accountingDate: { [Op.between]: [from, to] } }, raw: true
    }) as unknown as Row[]

    if (credits.length) {
      const sum = (field: string) => credits.reduce((total, row) => total + big(row[field]), 0n)

      rows.push({ taxCode: 'Notas crédito', reason: 'Reversión', base: -pesos(sum('baseMinor')), tax: -pesos(sum('taxMinor')), deductible: -pesos(sum('deductibleMinor')), nonRecoverable: 0 })
    }

    return rows
  }

  /** Mercancía recibida y no facturada ni devuelta (pasivo estimado 220510), por línea. */
  async receiptsNotInvoiced (thirdPartyIds: string[] = []): Promise<ReportRow[]> {
    const receipts = await SequelizeGoodsReceiptModel.schema(this.schema).findAll({
      attributes: ['id', 'number', 'thirdPartyId', 'accountingDate'], where: { idStore: this.storeId, ...(thirdPartyIds.length ? { thirdPartyId: { [Op.in]: thirdPartyIds } } : {}), status: 'POSTED' }, raw: true
    }) as unknown as Row[]

    if (!receipts.length) return []
    const byId = new Map(receipts.map(row => [String(row.id), row]))
    const lines = await SequelizeGoodsReceiptLineModel.schema(this.schema).findAll({
      attributes: ['receiptId', 'unitType', 'unitId', 'qty', 'qtyInvoiced', 'qtyReturned', 'unitCostMinor'],
      where: { receiptId: { [Op.in]: [...byId.keys()] } }, raw: true
    }) as unknown as Row[]
    const pending = lines.filter(line => Number(line.qty) - Number(line.qtyInvoiced) - Number(line.qtyReturned) > 0)
    const names = await this.supplierNames(pending.map(line => String(byId.get(String(line.receiptId))?.thirdPartyId)))
    const units = await new SequelizePurchaseOrderRepository(this.storeId).unitNames(
      pending.map(line => ({ unitType: line.unitType as InventoryUnitType, unitId: String(line.unitId) })), undefined as never, false)

    return pending.map(line => {
      const receipt = byId.get(String(line.receiptId)) as Row
      const qty = Number(line.qty) - Number(line.qtyInvoiced) - Number(line.qtyReturned)

      return {
        date: String(receipt.accountingDate),
        receipt: Number(receipt.number),
        supplier: names.get(String(receipt.thirdPartyId)) ?? '',
        product: units.get(`${String(line.unitType)}:${String(line.unitId)}`) ?? 'Producto eliminado',
        qty,
        unitCost: pesos(big(line.unitCostMinor)),
        value: pesos(big(line.unitCostMinor) * BigInt(qty))
      }
    }).sort((a, b) => a.date.localeCompare(b.date))
  }
}
