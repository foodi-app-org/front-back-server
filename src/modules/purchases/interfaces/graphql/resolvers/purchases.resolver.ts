import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { scheduleInventoryFlush } from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'
import type { GraphQLContext } from '@shared/types/context'

import { type DirectPurchaseInput } from '../../../application/direct-purchase'
import { type TaxPreview, type TaxPreviewLineInput } from '../../../application/invoice-tax-preview'
import { PurchaseReports, type PurchaseTrendPoint } from '../../../application/purchase-reports'
import {
 type InventoryUnitType, PurchaseError, type PurchaseOrderInput
} from '../../../domain/purchase-order'
import { type SupplierDocKind } from '../../../domain/supplier-invoice'
import {
 type GoodsReceiptView, type ReceiptInput, type ReceiptListFilter, type ReceiptMovementView, type ReceiptSummaryView, SequelizeGoodsReceiptRepository, type ValuationView
} from '../../../infrastructure/repositories/sequelize-goods-receipt.repository'
import {
 type PurchaseOrderListFilter, type PurchaseOrderSummary, type PurchaseOrderView, SequelizePurchaseOrderRepository, type SupplierProductCandidate, type SupplierProductView
} from '../../../infrastructure/repositories/sequelize-purchase-order.repository'
import {
 type CreditNoteInput, type CreditNoteView, SequelizeSupplierCreditNoteRepository
} from '../../../infrastructure/repositories/sequelize-supplier-credit-note.repository'
import {
 SequelizeSupplierInvoiceRepository, type SupplierInvoiceInput, type SupplierInvoiceListFilter, type SupplierInvoiceSummary, type SupplierInvoiceView
} from '../../../infrastructure/repositories/sequelize-supplier-invoice.repository'
import {
 type ApplicationInput, type PayableRow, type PayablesQuery, type PayablesSummary, SequelizeSupplierPaymentRepository, type SettlementQuoteView, type SettlementView, type SupplierPaymentInput, type SupplierPaymentView
} from '../../../infrastructure/repositories/sequelize-supplier-payment.repository'
import { directPurchase } from '../../../main/factories/direct-purchase.factory'

/** Errores de negocio → payload con código; el resto sube como error del servidor. */
export async function purchaseGuard<T extends object> (empty: T, run: () => Promise<T>): Promise<T & { success: boolean, message: string | null, code: string | null }> {
  try {
    return { success: true, message: null, code: null, ...(await run()) }
  } catch (error) {
    if (error instanceof PurchaseError) return { ...empty, success: false, message: error.message, code: error.code }
    throw error
  }
}

/**
 * Igual que `purchaseGuard`, para los documentos que mueven existencias: con el documento ya confirmado publica de
 * inmediato la disponibilidad encolada en su transacción (mismo aviso que una venta), sin esperar al barrido periódico.
 */
async function stockGuard<T extends object> (storeId: string, empty: T, run: () => Promise<T>): ReturnType<typeof purchaseGuard<T>> {
  const result = await purchaseGuard(empty, run)

  if (result.success) scheduleInventoryFlush(storeId)

  return result
}

const repo = (storeId: string) => new SequelizePurchaseOrderRepository(storeId)
const noOrder = { order: null as PurchaseOrderView | null }
const receipts = (storeId: string) => new SequelizeGoodsReceiptRepository(storeId)
const noReceipt = { receipt: null as GoodsReceiptView | null }
const invoices = (storeId: string) => new SequelizeSupplierInvoiceRepository(storeId)
const noInvoice = { invoice: null as SupplierInvoiceView | null }
const payments = (storeId: string) => new SequelizeSupplierPaymentRepository(storeId)
const noPayment = { payment: null as SupplierPaymentView | null }
const credits = (storeId: string) => new SequelizeSupplierCreditNoteRepository(storeId)
const notFound = (): never => { throw new PurchaseError('PURCHASE_ORDER_NOT_FOUND', 'La orden de compra no existe') }

export const purchasesResolvers = {
  Query: {
    purchaseOrders: async (_: unknown, args: PurchaseOrderListFilter, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ items: [] as PurchaseOrderView[], total: 0 }, async () => await repo(storeId).list(args))
    },
    purchaseOrderSummary: async (_: unknown, args: Pick<PurchaseOrderListFilter, 'search' | 'thirdPartyId'>, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ summary: null as PurchaseOrderSummary | null }, async () => ({ summary: await repo(storeId).summary(args) }))
    },
    purchaseOrder: async (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard(noOrder, async () => ({ order: await repo(storeId).get(args.id) ?? notFound() }))
    },
    purchaseTrend: async (_: unknown, args: { from: string, to: string, thirdPartyId?: string }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await purchaseGuard({ items: [] as PurchaseTrendPoint[], total: '0.00', purchases: '0.00', credits: '0.00' }, async () => await new PurchaseReports(actor.storeId).trend(args.from, args.to, args.thirdPartyId))
    },
    supplierProducts: async (_: unknown, args: { thirdPartyId?: string, unitType?: InventoryUnitType, unitId?: string, unitIds?: string[], search?: string, limit?: number, offset?: number }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ items: [] as SupplierProductView[], total: 0 }, async () => await repo(storeId).listSupplierProducts(args))
    },
    supplierProductCounts: async (_: unknown, args: { thirdPartyIds: string[] }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ items: [] as Array<{ thirdPartyId: string, total: number }> }, async () => ({ items: await repo(storeId).countSupplierProducts(args.thirdPartyIds) }))
    },
    supplierProductCandidates: async (_: unknown, args: Parameters<SequelizePurchaseOrderRepository['searchSupplierProductCandidates']>[0], context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ items: [] as SupplierProductCandidate[], nextCursor: null as string | null }, async () => await repo(storeId).searchSupplierProductCandidates(args))
    },
    goodsReceipts: async (_: unknown, args: ReceiptListFilter & { sort?: string, direction?: string, limit?: number, offset?: number }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ items: [] as GoodsReceiptView[], total: 0 }, async () => await receipts(storeId).list(args))
    },
    goodsReceiptsSummary: async (_: unknown, args: Omit<ReceiptListFilter, 'status'>, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ summary: null as ReceiptSummaryView | null }, async () => ({ summary: await receipts(storeId).summary(args) }))
    },
    goodsReceiptMovements: async (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ items: [] as ReceiptMovementView[] }, async () => ({ items: await receipts(storeId).movements(args.id) }))
    },
    goodsReceipt: async (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard(noReceipt, async () => ({ receipt: await receipts(storeId).get(args.id) ?? (() => { throw new PurchaseError('PURCHASE_RECEIPT_NOT_FOUND', 'La recepción no existe') })() }))
    },
    supplierInvoices: async (_: unknown, args: SupplierInvoiceListFilter, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ items: [] as SupplierInvoiceView[], total: 0 }, async () => await invoices(storeId).list(args))
    },
    supplierInvoiceSummary: async (_: unknown, args: { asOf?: string | null, dueSoonDays?: number | null }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ summary: null as SupplierInvoiceSummary | null }, async () => ({ summary: await invoices(storeId).summary(args.asOf ?? undefined, args.dueSoonDays ?? undefined) }))
    },
    supplierInvoiceTaxPreview: async (_: unknown, args: { input: { thirdPartyId?: string | null, docKind: SupplierDocKind, issueDate: string, lines: TaxPreviewLineInput[] } }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ preview: null as TaxPreview | null }, async () => ({ preview: await invoices(storeId).taxPreview(args.input) }))
    },
    supplierInvoice: async (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard(noInvoice, async () => ({ invoice: await invoices(storeId).get(args.id) ?? (() => { throw new PurchaseError('PURCHASE_INVOICE_NOT_FOUND', 'La factura no existe') })() }))
    },
    pendingReceiptLines: async (_: unknown, args: { thirdPartyId: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ items: [] as Awaited<ReturnType<SequelizeSupplierInvoiceRepository['pendingReceiptLines']>> }, async () => ({ items: await invoices(storeId).pendingReceiptLines(args.thirdPartyId) }))
    },
    supplierPayments: async (_: unknown, args: { thirdPartyId?: string, limit?: number, offset?: number }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ items: [] as SupplierPaymentView[], total: 0 }, async () => await payments(storeId).list(args))
    },
    supplierPayables: async (_: unknown, args: PayablesQuery, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ items: [] as PayableRow[], total: 0, summary: null as PayablesSummary | null }, async () => await payments(storeId).payablesPage(args))
    },
    supplierSettlementQuote: async (_: unknown, args: { thirdPartyId: string, sessionId: string, amount: string }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await purchaseGuard({ quote: null as SettlementQuoteView | null }, async () => ({ quote: await payments(actor.storeId).settlementQuote(args, actor.id) }))
    },
    supplierPaymentSettlement: async (_: unknown, args: { paymentId: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ settlement: null as SettlementView | null }, async () => ({ settlement: await payments(storeId).settlement(args.paymentId) }))
    },
    supplierCreditNotes: async (_: unknown, args: { invoiceId: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ items: [] as CreditNoteView[] }, async () => ({ items: await credits(storeId).listCreditNotes(args.invoiceId) }))
    },
    inventoryValuations: async (_: unknown, args: { units: Array<{ unitType: InventoryUnitType, unitId: string }> }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      if (args.units.length > 500) throw new PurchaseError('VALUATION_TOO_MANY_UNITS', 'Máximo 500 productos por consulta')

      return await purchaseGuard({ items: [] as ValuationView[] }, async () => ({ items: await receipts(storeId).valuations(args.units) }))
    }
  },
  Mutation: {
    createPurchaseOrder: async (_: unknown, args: { idempotencyKey: string, input: PurchaseOrderInput }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await purchaseGuard(noOrder, async () => ({ order: await repo(actor.storeId).create({ ...args.input, idempotencyKey: args.idempotencyKey }, actor.id) }))
    },
    updatePurchaseOrder: async (_: unknown, args: { id: string, input: PurchaseOrderInput, expectedUpdatedAt?: string | null }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard(noOrder, async () => ({ order: await repo(storeId).update(args.id, args.input, args.expectedUpdatedAt) }))
    },
    approvePurchaseOrder: async (_: unknown, args: { id: string, expectedUpdatedAt?: string | null }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await purchaseGuard(noOrder, async () => ({ order: await repo(actor.storeId).approve(args.id, actor.id, args.expectedUpdatedAt) }))
    },
    cancelPurchaseOrder: async (_: unknown, args: { id: string, reason: string }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await purchaseGuard(noOrder, async () => ({ order: await repo(actor.storeId).finish(args.id, 'cancel', args.reason, actor.id) }))
    },
    closePurchaseOrder: async (_: unknown, args: { id: string, reason: string, expectedUpdatedAt?: string | null }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await purchaseGuard(noOrder, async () => ({ order: await repo(actor.storeId).finish(args.id, 'close', args.reason, actor.id, args.expectedUpdatedAt) }))
    },
    registerDirectPurchase: async (_: unknown, args: { idempotencyKey: string, input: DirectPurchaseInput }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await stockGuard(actor.storeId, noInvoice, async () => ({ invoice: await directPurchase(actor.storeId).execute(args.input, args.idempotencyKey, actor.id) }))
    },
    registerSupplierInvoice: async (_: unknown, args: { idempotencyKey: string, input: SupplierInvoiceInput }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await purchaseGuard(noInvoice, async () => ({ invoice: await invoices(actor.storeId).register({ ...args.input, idempotencyKey: args.idempotencyKey }, actor.id) }))
    },
    voidSupplierInvoice: async (_: unknown, args: { id: string, reason: string }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await purchaseGuard(noInvoice, async () => ({ invoice: await invoices(actor.storeId).void(args.id, args.reason, actor.id) }))
    },
    paySupplier: async (_: unknown, args: { idempotencyKey: string, input: SupplierPaymentInput }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await purchaseGuard(noPayment, async () => {
        const paid = await payments(actor.storeId).pay({ ...args.input, idempotencyKey: args.idempotencyKey }, actor.id)

        return { payment: paid[0], payments: paid }
      })
    },
    applySupplierAdvance: async (_: unknown, args: { paymentId: string, applications: ApplicationInput[], idempotencyKey?: string }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await purchaseGuard(noPayment, async () => ({ payment: await payments(actor.storeId).applyAdvance(args.paymentId, args.applications, actor.id, args.idempotencyKey) }))
    },
    voidSupplierPayment: async (_: unknown, args: { id: string, reason: string, returnSessionId?: string | null, advanceBatch?: string | null }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await purchaseGuard({ ...noPayment, cashReturned: null as boolean | null }, async () => args.advanceBatch
        ? { payment: await payments(actor.storeId).voidAdvanceApplication(args.id, args.advanceBatch, args.reason, actor.id), cashReturned: null }
        : await payments(actor.storeId).void(args.id, args.reason, actor.id, args.returnSessionId))
    },
    registerSupplierCreditNote: async (_: unknown, args: { idempotencyKey: string, input: CreditNoteInput }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await stockGuard(actor.storeId, { creditNote: null as CreditNoteView | null }, async () => ({ creditNote: await credits(actor.storeId).registerCreditNote({ ...args.input, idempotencyKey: args.idempotencyKey }, actor.id) }))
    },
    returnGoodsToSupplier: async (_: unknown, args: { idempotencyKey: string, receiptLineId: string, qty: number, reason: string }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await stockGuard(actor.storeId, { id: null as string | null, number: null as number | null, cost: null as string | null, replayed: null as boolean | null }, async () => await credits(actor.storeId).returnGoods(args, actor.id))
    },
    receiveGoods: async (_: unknown, args: { idempotencyKey: string, input: ReceiptInput }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await stockGuard(actor.storeId, noReceipt, async () => ({ receipt: await receipts(actor.storeId).receive({ ...args.input, idempotencyKey: args.idempotencyKey }, actor.id) }))
    },
    reverseGoodsReceipt: async (_: unknown, args: { id: string, reason: string }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await stockGuard(actor.storeId, noReceipt, async () => ({ receipt: await receipts(actor.storeId).reverse(args.id, args.reason, actor.id) }))
    },
    openInventoryValuation: async (_: unknown, args: { idempotencyKey: string, lines: Array<{ unitType: InventoryUnitType, unitId: string, unitCost: string }> }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await purchaseGuard({ value: null as string | null, units: null as number | null, replayed: null as boolean | null }, async () => await receipts(actor.storeId).openValuation({ idempotencyKey: args.idempotencyKey, lines: args.lines }, actor.id))
    },
    upsertSupplierProduct: async (_: unknown, args: { input: Parameters<SequelizePurchaseOrderRepository['upsertSupplierProduct']>[0] }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({ supplierProduct: null as SupplierProductView | null }, async () => ({ supplierProduct: await repo(storeId).upsertSupplierProduct(args.input) }))
    },
    removeSupplierProduct: async (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await purchaseGuard({}, async () => {
        if (!(await repo(storeId).removeSupplierProduct(args.id))) throw new PurchaseError('PURCHASE_SUPPLIER_PRODUCT_NOT_FOUND', 'La relación no existe')

        return {}
      })
    }
  }
}
