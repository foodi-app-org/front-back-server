import type { SaleSettlement } from 'exact-cart-totals'
import type { TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import { decimalMinor } from '../../cash_management/domain/services/cash-money'
import { AccountingError, businessDate, type EntryDraft } from '../domain/journal'
import {
  cashMovementEntry, closingVarianceEntry, openingEntry, refundEntry, saleCollectionEntry,
  type MovementFacts, type PaymentFacts, type TaxFacts
} from '../domain/posting-rules'
import { postEntry, reverseEntry, type PostedEntry } from './ledger'

/**
 * Entry points used by the operational modules. Each one runs inside the
 * operation's own transaction: the operation and its accounting are atomic.
 */

/** True when the draft moves money; a zero operation (e.g. a free sale) has nothing to post. */
const movesMoney = (draft: EntryDraft): boolean =>
  draft.lines.some(line => line.debitMinor !== 0n || line.creditMinor !== 0n)

/**
 * A sale collected for $0 (free products, 100% discount) produces only zero
 * lines: there is no accounting fact, so it is skipped instead of failing the
 * sale with ACCOUNTING_TOO_FEW_LINES.
 */
export async function recordSaleCollection (tx: TransactionPort, store: string, payment: PaymentFacts | readonly PaymentFacts[], settlement: SaleSettlement): Promise<PostedEntry | null> {
  const saleId = (Array.isArray(payment) ? payment[0] : payment as PaymentFacts)?.saleId
  if (!saleId) throw new AccountingError('ACCOUNTING_NO_PAYMENT', 'Venta sin cobro')
  const draft = saleCollectionEntry(payment, settlement, await loadSaleTaxFacts(tx, store, saleId))
  return movesMoney(draft) ? postEntry(tx, store, draft) : null
}

/** Refund tax facts come from the refund's own persisted split (sale_refund_items), see loadRefundTaxFacts. */
export async function recordRefundPayment (tx: TransactionPort, store: string, payment: PaymentFacts, taxes?: TaxFacts | null): Promise<PostedEntry | null> {
  const draft = refundEntry(payment, taxes)
  return movesMoney(draft) ? postEntry(tx, store, draft) : null
}

const version = (raw: unknown): number | null => {
  if (raw == null) return null
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 0) throw new AccountingError('ACCOUNTING_TAX_VERSION', 'Versión fiscal inválida')
  return value
}

/**
 * TAX-2.4: fiscal facts of a sale from its persisted snapshot, inside the posting transaction
 * (the sale header and sale_tax_lines are written before the payment). Deterministic: fixed
 * ordering, exact decimals. Sales without engine version never read sale_tax_lines.
 */
export async function loadSaleTaxFacts (tx: TransactionPort, store: string, saleId: string): Promise<TaxFacts | null> {
  const header = (await tx.query<{ taxEngineVersion: unknown, taxDeliveryTotal: unknown, taxDeliveryCode: unknown }>(
    `SELECT "taxEngineVersion","taxDeliveryTotal","taxDeliveryCode" FROM ${tx.table('orders_statuses')} WHERE "stPId"=:saleId AND "idStore"=:store`,
    { saleId, store }))[0]
  const engineVersion = version(header?.taxEngineVersion)
  if (engineVersion == null || engineVersion < 1) return null
  const rows = await tx.query<{ taxCode: string | null, tax: unknown }>(
    `SELECT "taxCode","tax" FROM ${tx.table('sale_tax_lines')} WHERE "saleId"=:saleId AND "idStore"=:store
     ORDER BY "taxCode","taxKind","rate"`, { saleId, store })
  const deliveryMinor = header?.taxDeliveryTotal == null ? 0n : decimalMinor(String(header.taxDeliveryTotal))
  // D-14: impuesto fijo por unidad de las líneas en cortesía (snapshot de product_models_sold), a cargo del comercio.
  const courtesy = await tx.query<{ taxCode: string | null, taxAmount: unknown }>(
    `SELECT p."taxCode",p."taxAmount" FROM ${tx.table('orders_statuses')} o
     JOIN ${tx.table('shopping_carts')} c ON c."shoppingCartRefCode"=o."shoppingCartRefCode" AND c."idStore"=o."idStore"
     JOIN ${tx.table('product_models_sold')} p ON p."pId"=c."pId" AND p."pCodeRef"=o."pCodeRef" AND p."idStore"=o."idStore"
     WHERE o."stPId"=:saleId AND o."idStore"=:store AND c."free"=true AND p."taxKind"='PER_UNIT' AND p."taxAmount"<>0
     ORDER BY c."shoppingCartId"`, { saleId, store })
  return {
    engineVersion,
    lines: rows.map(row => ({ taxCode: snapshotCode(row.taxCode, row.tax), taxMinor: decimalMinor(String(row.tax)) })),
    // H5: impuesto del domicilio propio (ya sumado en sale_tax_lines); el asiento lo resta de DELIVERY_REVENUE.
    ...(deliveryMinor > 0n ? { delivery: { taxCode: String(header?.taxDeliveryCode ?? ''), taxMinor: deliveryMinor } } : {}),
    ...(courtesy.length ? { courtesy: courtesy.map(row => ({ taxCode: snapshotCode(row.taxCode, row.taxAmount), taxMinor: decimalMinor(String(row.taxAmount)) })) } : {})
  }
}

/** TAX-2.5: tax returned by a refund, from the split persisted on its lines. */
export async function loadRefundTaxFacts (tx: TransactionPort, store: string, refundId: string): Promise<TaxFacts | null> {
  const header = (await tx.query<{ taxEngineVersion: unknown }>(
    `SELECT "taxEngineVersion" FROM ${tx.table('sale_refunds')} WHERE "id"=:refundId AND "idStore"=:store`,
    { refundId, store }))[0]
  const engineVersion = version(header?.taxEngineVersion)
  if (engineVersion == null || engineVersion < 1) return null
  const rows = await tx.query<{ taxCode: string | null, taxAmountMinor: unknown }>(
    `SELECT "taxCode","taxAmountMinor" FROM ${tx.table('sale_refund_items')} WHERE "refundId"=:refundId AND "idStore"=:store
     ORDER BY "shoppingCartId","id"`, { refundId, store })
  return {
    engineVersion,
    // Línea sin snapshot fiscal (ambos NULL) = sin impuesto. Uno solo NULL es un snapshot roto: nunca se vuelve 0.
    lines: rows.filter(row => row.taxCode != null || row.taxAmountMinor != null)
      .map(row => ({ taxCode: snapshotCode(row.taxCode, row.taxAmountMinor), taxMinor: BigInt(String(row.taxAmountMinor)) }))
  }
}

/** H11 (RT-02-03): un snapshot fiscal con código o importe NULL falla explícito en vez de contabilizarse como 0. */
function snapshotCode (taxCode: string | null, amount: unknown): string {
  if (taxCode == null || amount == null) {
    throw new AccountingError('ACCOUNTING_TAX_SNAPSHOT_INCOMPLETE', 'El desglose fiscal persistido tiene código o importe vacío')
  }
  return String(taxCode)
}

export async function recordCashMovement (tx: TransactionPort, store: string,
  movement: MovementFacts & { originalMovementId?: string | null }): Promise<PostedEntry | null> {
  if (movement.type === 'REVERSAL') {
    if (!movement.originalMovementId) return null
    return reverseEntry(tx, store, {
      originalSourceType: 'CASH_MOVEMENT',
      originalSourceId: movement.originalMovementId,
      sourceId: movement.id,
      accountingDate: businessDate(movement.createdAt),
      description: 'Reversión de movimiento de caja',
      createdBy: movement.actorId
    })
  }
  const draft = cashMovementEntry(movement)
  return draft ? postEntry(tx, store, draft) : null
}

export async function recordCashOpening (tx: TransactionPort, store: string, session: {
  id: string, registerId: string, openingSource: string, openingMinor: string,
  openingVarianceMinor: string | null, openedBy: string, openedAt: string
}): Promise<PostedEntry | null> {
  const draft = openingEntry({
    sessionId: session.id,
    registerId: session.registerId,
    source: session.openingSource as 'PREVIOUS_SESSION' | 'TREASURY' | 'OTHER_DOCUMENTED',
    openingMinor: session.openingMinor,
    openingVarianceMinor: session.openingVarianceMinor,
    actorId: session.openedBy,
    openedAt: session.openedAt
  })
  return draft ? postEntry(tx, store, draft) : null
}

export async function recordCashClosing (tx: TransactionPort, store: string, session: {
  id: string, registerId: string, varianceMinor: string | null, closedBy: string | null, closedAt: string | null
}): Promise<PostedEntry | null> {
  const draft = closingVarianceEntry({
    sessionId: session.id,
    registerId: session.registerId,
    varianceMinor: session.varianceMinor ?? '0',
    actorId: session.closedBy ?? 'system',
    closedAt: session.closedAt ?? new Date().toISOString()
  })
  return draft ? postEntry(tx, store, draft) : null
}
