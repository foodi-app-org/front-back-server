import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'

import { DirectPurchase } from '../../application/direct-purchase'
import type { PurchaseTransaction } from '../../infrastructure/repositories/purchase-transaction'
import { SequelizeGoodsReceiptRepository } from '../../infrastructure/repositories/sequelize-goods-receipt.repository'
import { requestHashOf } from '../../infrastructure/repositories/sequelize-purchase-order.repository'
import { SequelizeSupplierInvoiceRepository, type SupplierInvoiceView } from '../../infrastructure/repositories/sequelize-supplier-invoice.repository'

export const directPurchase = (storeId: string) => {
  const unit = new SequelizeCashRepository(storeId)
  const receipts = new SequelizeGoodsReceiptRepository(storeId, unit)
  const invoices = new SequelizeSupplierInvoiceRepository(storeId, unit)

  return new DirectPurchase<PurchaseTransaction, SupplierInvoiceView>({
    fingerprint: requestHashOf,
    transaction: async work => await unit.transaction(async (port, transaction) => await work({ port, transaction })),
    receive: async (input, actorId, scope) => await receipts.receive(input, actorId, scope),
    invoice: async (input, actorId, scope) => await invoices.register(input, actorId, scope)
  })
}
