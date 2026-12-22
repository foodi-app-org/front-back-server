import { formatMinor } from 'exact-cart-totals'
import { literal, Op, type Transaction } from 'sequelize'

import { openExpenseBalances } from '@modules/expenses/infrastructure/repositories/sequelize-expense.repository'

import { SequelizeGoodsReceiptLineModel, SequelizeGoodsReceiptModel } from './db/sequelize/models/sequelize-goods-receipt.models'
import { SequelizePurchaseOrderModel } from './db/sequelize/models/sequelize-purchase-order.models'
import { SequelizeSupplierInvoiceModel } from './db/sequelize/models/sequelize-supplier-invoice.models'
import { SequelizeSupplierPaymentModel } from './db/sequelize/models/sequelize-supplier-payment.models'

type Row = Record<string, unknown>
const big = (value: unknown): bigint => BigInt(String(value ?? '0'))
const sum = (values: bigint[]): bigint => values.reduce((total, value) => total + value, 0n)

/** Lo que sigue abierto con un proveedor: se avisa antes de archivarlo e impide quitarle el rol. */
export interface SupplierPending {
  openBalance: string
  openDocuments: number
  advances: string
  openOrders: number
  /** Recepciones con mercancía que aún no tiene factura. */
  uninvoicedReceipts: number
}

export const hasPending = (pending: SupplierPending): boolean =>
  pending.openDocuments > 0 || pending.advances !== '0.00' || pending.openOrders > 0 || pending.uninvoicedReceipts > 0

export async function supplierPending (storeId: string, schema: string, thirdPartyId: string, transaction: Transaction): Promise<SupplierPending> {
  const scope = { idStore: storeId, thirdPartyId }
  const options = { raw: true, transaction } as const
  const invoices = await SequelizeSupplierInvoiceModel.schema(schema).findAll({
    attributes: ['totalMinor', 'paidMinor', 'creditedMinor'], where: { ...scope, status: 'POSTED', [Op.and]: [literal('("totalMinor" - "paidMinor" - "creditedMinor") > 0')] }, ...options
  }) as unknown as Row[]
  const expenses = (await openExpenseBalances(storeId, transaction)).filter(row => row.thirdPartyId === thirdPartyId)
  const payments = await SequelizeSupplierPaymentModel.schema(schema).findAll({
    attributes: ['amountMinor', 'appliedMinor'], where: { ...scope, status: 'POSTED', [Op.and]: [literal('("amountMinor" - "appliedMinor") > 0')] }, ...options
  }) as unknown as Row[]
  const openOrders = await SequelizePurchaseOrderModel.schema(schema).count({ where: { ...scope, status: { [Op.in]: ['DRAFT', 'APPROVED', 'PARTIALLY_RECEIVED'] } }, transaction })
  const receipts = await SequelizeGoodsReceiptModel.schema(schema).findAll({ attributes: ['id'], where: { ...scope, status: 'POSTED' }, ...options }) as unknown as Row[]
  const lines = receipts.length === 0
    ? []
    : await SequelizeGoodsReceiptLineModel.schema(schema).findAll({
      attributes: ['receiptId'], where: { receiptId: { [Op.in]: receipts.map(row => String(row.id)) }, [Op.and]: [literal('("qty" - "qtyInvoiced" - "qtyReturned") > 0')] }, ...options
    }) as unknown as Row[]
  return {
    openBalance: formatMinor(sum([...invoices.map(row => big(row.totalMinor) - big(row.paidMinor) - big(row.creditedMinor)), ...expenses.map(row => row.balanceMinor)])),
    openDocuments: invoices.length + expenses.length,
    advances: formatMinor(sum(payments.map(row => big(row.amountMinor) - big(row.appliedMinor)))),
    openOrders,
    uninvoicedReceipts: new Set(lines.map(row => String(row.receiptId))).size
  }
}
