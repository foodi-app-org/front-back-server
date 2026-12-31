import { createHash } from 'node:crypto'
import type { QueryInterface } from 'sequelize'

import {
 goodsReceiptColumns, goodsReceiptLineColumns, inventoryOpeningColumns
} from './models/sequelize-goods-receipt.models'
import {
  purchaseCounterColumns,
  purchaseOrderColumns,
  purchaseOrderLineColumns,
  supplierProductColumns
} from './models/sequelize-purchase-order.models'
import {
 purchaseReturnColumns, supplierCreditNoteColumns, supplierCreditNoteLineColumns
} from './models/sequelize-supplier-credit-note.models'
import { supplierInvoiceColumns, supplierInvoiceLineColumns } from './models/sequelize-supplier-invoice.models'
import { paymentApplicationColumns, supplierPaymentColumns } from './models/sequelize-supplier-payment.models'

const tableOf = (schema: string, tableName: string) => ({ tableName, schema })

/**
 * DDL de compras por tenant. F3: producto-proveedor, órdenes de compra y consecutivos. La migración de tenant
 * que delega aquí se crea con el backend detenido (ver «Proveedores - Estado del módulo» en el vault).
 */
export async function createPurchaseOrderTables (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const ix = 'pur_' + createHash('sha256').update(schemaName).digest('hex').slice(0, 12)

  await qi.sequelize.transaction(async transaction => {
    const supplierProducts = tableOf(schemaName, 'supplier_products')

    await qi.createTable(supplierProducts, supplierProductColumns, { transaction })
    await qi.addIndex(supplierProducts, ['thirdPartyId', 'unitType', 'unitId'], { unique: true, name: `${ix}_sp_unit`, transaction })
    await qi.addIndex(supplierProducts, ['unitType', 'unitId'], { name: `${ix}_sp_by_unit`, transaction })

    const orders = tableOf(schemaName, 'purchase_orders')

    await qi.createTable(orders, purchaseOrderColumns, { transaction })
    await qi.addIndex(orders, ['idStore', 'number'], { unique: true, name: `${ix}_po_number`, transaction })
    await qi.addIndex(orders, ['idempotencyKey'], { unique: true, name: `${ix}_po_idem`, transaction })
    await qi.addIndex(orders, ['idStore', 'status', 'number'], { name: `${ix}_po_status`, transaction })
    await qi.addIndex(orders, ['thirdPartyId', 'number'], { name: `${ix}_po_party`, transaction })

    const lines = tableOf(schemaName, 'purchase_order_lines')

    await qi.createTable(lines, purchaseOrderLineColumns, { transaction })
    await qi.addIndex(lines, ['orderId', 'lineNo'], { unique: true, name: `${ix}_pol_line`, transaction })
    await qi.addIndex(lines, ['orderId', 'unitType', 'unitId'], { unique: true, name: `${ix}_pol_unit`, transaction })

    await qi.createTable(tableOf(schemaName, 'purchase_counters'), purchaseCounterColumns, { transaction })

    // F4: recepciones y apertura valorada.
    const receipts = tableOf(schemaName, 'goods_receipts')

    await qi.createTable(receipts, goodsReceiptColumns, { transaction })
    await qi.addIndex(receipts, ['idStore', 'number'], { unique: true, name: `${ix}_gr_number`, transaction })
    await qi.addIndex(receipts, ['idempotencyKey'], { unique: true, name: `${ix}_gr_idem`, transaction })
    await qi.addIndex(receipts, ['purchaseOrderId'], { name: `${ix}_gr_order`, transaction })
    await qi.addIndex(receipts, ['thirdPartyId', 'number'], { name: `${ix}_gr_party`, transaction })
    await qi.addIndex(receipts, ['idStore', 'accountingDate'], { name: `${ix}_gr_acct`, transaction })
    const receiptLines = tableOf(schemaName, 'goods_receipt_lines')

    await qi.createTable(receiptLines, goodsReceiptLineColumns, { transaction })
    await qi.addIndex(receiptLines, ['receiptId', 'lineNo'], { unique: true, name: `${ix}_grl_line`, transaction })
    await qi.addIndex(receiptLines, ['unitType', 'unitId'], { name: `${ix}_grl_unit`, transaction })
    await qi.createTable(tableOf(schemaName, 'inventory_openings'), inventoryOpeningColumns, { transaction })

    // F5: facturas de proveedor. `docKey` único = mismo documento del proveedor no se registra dos veces.
    const invoices = tableOf(schemaName, 'supplier_invoices')

    await qi.createTable(invoices, supplierInvoiceColumns, { transaction })
    await qi.addIndex(invoices, ['idStore', 'number'], { unique: true, name: `${ix}_si_number`, transaction })
    await qi.addIndex(invoices, ['docKey'], { unique: true, name: `${ix}_si_doc`, transaction })
    await qi.addIndex(invoices, ['idempotencyKey'], { unique: true, name: `${ix}_si_idem`, transaction })
    await qi.addIndex(invoices, ['thirdPartyId', 'status', 'dueDate'], { name: `${ix}_si_party_due`, transaction })
    await qi.addIndex(invoices, ['idStore', 'accountingDate'], { name: `${ix}_si_acct`, transaction })
    const invoiceLines = tableOf(schemaName, 'supplier_invoice_lines')

    await qi.createTable(invoiceLines, supplierInvoiceLineColumns, { transaction })
    await qi.addIndex(invoiceLines, ['invoiceId', 'lineNo'], { unique: true, name: `${ix}_sil_line`, transaction })
    await qi.addIndex(invoiceLines, ['receiptLineId'], { name: `${ix}_sil_receipt_line`, transaction })

    // F9: pagos y aplicaciones.
    const payments = tableOf(schemaName, 'supplier_payments')

    await qi.createTable(payments, supplierPaymentColumns, { transaction })
    await qi.addIndex(payments, ['idStore', 'number'], { unique: true, name: `${ix}_sp_number`, transaction })
    await qi.addIndex(payments, ['idempotencyKey'], { unique: true, name: `${ix}_sp_idem`, transaction })
    await qi.addIndex(payments, ['thirdPartyId', 'status'], { name: `${ix}_sp_party`, transaction })
    await qi.addIndex(payments, ['idStore', 'accountingDate'], { name: `${ix}_sp_acct`, transaction })
    await qi.addIndex(payments, ['settlementId'], { name: `${ix}_sp_settle`, transaction })
    const applications = tableOf(schemaName, 'supplier_payment_applications')

    await qi.createTable(applications, paymentApplicationColumns, { transaction })
    await qi.addIndex(applications, ['paymentId'], { name: `${ix}_spa_payment`, transaction })
    await qi.addIndex(applications, ['invoiceId'], { name: `${ix}_spa_invoice`, transaction })

    // F10: notas crédito y devoluciones de mercancía no facturada.
    const notes = tableOf(schemaName, 'supplier_credit_notes')

    await qi.createTable(notes, supplierCreditNoteColumns, { transaction })
    await qi.addIndex(notes, ['idStore', 'number'], { unique: true, name: `${ix}_scn_number`, transaction })
    await qi.addIndex(notes, ['docKey'], { unique: true, name: `${ix}_scn_doc`, transaction })
    await qi.addIndex(notes, ['idempotencyKey'], { unique: true, name: `${ix}_scn_idem`, transaction })
    await qi.addIndex(notes, ['invoiceId'], { name: `${ix}_scn_invoice`, transaction })
    await qi.addIndex(notes, ['idStore', 'accountingDate'], { name: `${ix}_scn_acct`, transaction })
    const noteLines = tableOf(schemaName, 'supplier_credit_note_lines')

    await qi.createTable(noteLines, supplierCreditNoteLineColumns, { transaction })
    await qi.addIndex(noteLines, ['creditNoteId'], { name: `${ix}_scnl_note`, transaction })
    const returns = tableOf(schemaName, 'purchase_returns')

    await qi.createTable(returns, purchaseReturnColumns, { transaction })
    await qi.addIndex(returns, ['idStore', 'number'], { unique: true, name: `${ix}_pr_number`, transaction })
    await qi.addIndex(returns, ['idempotencyKey'], { unique: true, name: `${ix}_pr_idem`, transaction })
    await qi.addIndex(returns, ['receiptLineId'], { name: `${ix}_pr_receipt_line`, transaction })
  })
}

export async function dropPurchaseOrderTables (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  for (const name of ['purchase_returns', 'supplier_credit_note_lines', 'supplier_credit_notes', 'supplier_payment_applications', 'supplier_payments', 'supplier_invoice_lines', 'supplier_invoices', 'inventory_openings', 'goods_receipt_lines', 'goods_receipts', 'purchase_counters', 'purchase_order_lines', 'purchase_orders', 'supplier_products']) {
    await qi.dropTable(tableOf(schemaName, name))
  }
}
