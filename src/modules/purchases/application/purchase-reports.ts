import { isIsoDate } from '@modules/third_parties/domain/third-party'
import { purchaseFail } from '../domain/purchase-order'
import { formatMinor } from 'exact-cart-totals'
import { Op } from 'sequelize'

/** Neto del día o del periodo: un día solo con notas crédito es negativo y formatMinor no acepta signo. */
const signedMinor = (value: bigint): string => value < 0n ? `-${formatMinor(-value)}` : formatMinor(value)

import { sequelizeStockHistoryProbe, tableHasColumns } from '@modules/stock/infrastructure/stock-history-source'
import { SequelizeThirdPartyModel } from '@modules/third_parties/infrastructure/db/sequelize/models/sequelize-third-party.model'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import type { InventoryUnitType } from '../domain/purchase-order'
import { SequelizePurchaseOrderRepository } from '../infrastructure/repositories/sequelize-purchase-order.repository'
import { SequelizeGoodsReceiptLineModel, SequelizeGoodsReceiptModel } from '../infrastructure/db/sequelize/models/sequelize-goods-receipt.models'
import { SequelizeSupplierCreditNoteModel } from '../infrastructure/db/sequelize/models/sequelize-supplier-credit-note.models'
import { SequelizeSupplierInvoiceLineModel, SequelizeSupplierInvoiceModel } from '../infrastructure/db/sequelize/models/sequelize-supplier-invoice.models'

type Row = Record<string, unknown>
export interface PurchaseTrendPoint { date: string, purchases: string, credits: string, net: string }
export type ReportRow = Record<string, string | number>
const big = (value: unknown): bigint => BigInt(String(value ?? '0'))
const pesos = (value: bigint): number => Number(formatMinor(value))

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

  /** IVA descontable del periodo por tarifa y motivo, menos el revertido por notas crédito. */
  async vatDeductible (from: string, to: string, thirdPartyIds: string[] = []): Promise<ReportRow[]> {
    const invoices = await SequelizeSupplierInvoiceModel.schema(this.schema).findAll({
      attributes: ['id'], where: { idStore: this.storeId, ...(thirdPartyIds.length ? { thirdPartyId: { [Op.in]: thirdPartyIds } } : {}), status: 'POSTED', accountingDate: { [Op.between]: [from, to] } }, raw: true
    }) as unknown as Row[]
    const groups = new Map<string, { base: bigint, tax: bigint, deductible: bigint, nonRecoverable: bigint }>()
    if (invoices.length) {
      const lines = await SequelizeSupplierInvoiceLineModel.schema(this.schema).findAll({
        attributes: ['taxCode', 'deductReason', 'baseMinor', 'taxMinor', 'deductibleMinor', 'nonRecoverableMinor'],
        where: { invoiceId: { [Op.in]: invoices.map(row => String(row.id)) } }, raw: true
      }) as unknown as Row[]
      for (const line of lines) {
        const key = `${String(line.taxCode ?? 'SIN_IMPUESTO')}|${String(line.deductReason)}`
        const group = groups.get(key) ?? { base: 0n, tax: 0n, deductible: 0n, nonRecoverable: 0n }
        group.base += big(line.baseMinor)
        group.tax += big(line.taxMinor)
        group.deductible += big(line.deductibleMinor)
        group.nonRecoverable += big(line.nonRecoverableMinor)
        groups.set(key, group)
      }
    }
    const rows: ReportRow[] = [...groups.entries()].map(([key, group]) => {
      const [taxCode, reason] = key.split('|')
      return { taxCode, reason, base: pesos(group.base), tax: pesos(group.tax), deductible: pesos(group.deductible), nonRecoverable: pesos(group.nonRecoverable) }
    })
    const credits = await SequelizeSupplierCreditNoteModel.schema(this.schema).findAll({
      attributes: ['baseMinor', 'taxMinor', 'deductibleMinor'], where: { idStore: this.storeId, ...(thirdPartyIds.length ? { thirdPartyId: { [Op.in]: thirdPartyIds } } : {}), accountingDate: { [Op.between]: [from, to] } }, raw: true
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
