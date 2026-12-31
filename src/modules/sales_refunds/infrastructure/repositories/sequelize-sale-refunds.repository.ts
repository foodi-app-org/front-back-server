import { randomUUID } from 'node:crypto'

import type { Transaction } from 'sequelize'
import { scheduleFiscal } from '@modules/electronic_invoicing/infrastructure/fiscal-schedule'
import { scheduleInventoryFlush } from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'
import { InventoryLedger } from '@modules/stock/infrastructure/reservations/inventory-ledger'
import { type StockHistoryProbe,stockHistorySourceRow, tableHasColumns } from '@modules/stock/infrastructure/stock-history-source'
import { bogotaDate } from '@modules/third_parties/domain/third-party'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import { loadRefundTaxFacts, recordRefundPayment } from '../../../accounting/application/record-operations'
import {
 find, fingerprint, insert, lockSession, normalize,now, postMovement
} from '../../../cash_management/application/use-cases/cash-operations'
import type { CashSession } from '../../../cash_management/domain/entities/cash.entity'
import type { CashRepository, TransactionPort } from '../../../cash_management/domain/repositories/cash.repository'
import {
 asMinor, decimalMinor, nonnegative, signedMinor, text
} from '../../../cash_management/domain/services/cash-money'
import { assertOpen, policyOf } from '../../../cash_management/domain/services/cash-state'
import { SequelizeCashRepository } from '../../../cash_management/infrastructure/repositories/sequelize-cash.repository'
import type { SalePayment } from '../../../payments/domain/entities/sale-payment.entity'
import { MAX_SALE_LINES } from '../../../status_order/domain/sale-limits'
import { saleViewsOf } from '../../../status_order/infrastructure/persistence/sale-history.views'
import type {
 SaleRefund, SaleRefundItem, SaleRefundLeg
} from '../../domain/refund.entity'
import { assertRefundCash } from '../../domain/refund-cash-eligibility'
import {
 asSafeInt, ensure, extraDelta
} from '../../domain/refund-math'
import type {
 PendingRefundSummary, RefundCashSessionInfo, RefundOriginalPayment, RefundSaleSnapshot, RefundWork, RestockBlock, RestockUnit, SaleRefundsRepository,SoldRefundLine, StoredRefund
} from '../../domain/repositories/sale-refunds.repository'

/** Medios que admite una venta mixta (igual que `SalePaymentRegistration`). */
const MAX_PAYMENTS = 4

type SaleRow = { stPId: string; pCodeRef: string; shoppingCartRefCode: string; totalProductsPrice: string | number; netTotal: string | number | null; taxEngineVersion: number | string | null }
type SoldRow = { shoppingCartId: string; soldPid: string; pName: string; catalogProductId: string; cantProducts: number | string; soldRecordedQuantity: number | string; priceProduct: number | string; free: boolean | number | string
  taxCode: string | null; taxKind?: string | null; taxRate: number | string | null; taxIncluded: boolean | number | string | null; taxBase: number | string | null; taxAmount: number | string | null }
type SoldExtraRow = { originalExPid: string; extraPrice: number | string; quantity: number | string }
type StockRow = { stock: number | string; manageStock: boolean | number | string; previousStock: number | string | null }
type ExtendedRefund = SaleRefund & { confirmationKey: string | null; confirmationHash: string | null; cancelKey: string | null; cancelHash: string | null }

/** Reparto fiscal de la línea devuelta (migración 20261130150000-refund-tax-split). */
const REFUND_ITEM_TAX_COLUMNS = ['taxCode', 'taxRate', 'taxBaseMinor', 'taxAmountMinor'] as const

function active(raw: unknown): boolean { return raw === true || raw === 1 || raw === '1' }
function minorAmount(raw: unknown): bigint { return decimalMinor(String(raw ?? '')) }

export class SqlRefundUnit implements RefundWork {
  /** Esta transacción reintegró existencias: al confirmarse hay disponibilidad encolada por publicar. */
  stockChanged = false

  /** Se anotó una nota fiscal: tras el commit se despierta la cola. */
  fiscalPending = false

  constructor(private readonly tx: TransactionPort, private readonly store: string) {}

  async lockSale(reference: string): Promise<void> {
    // Portable pessimistic write lock: PostgreSQL locks this row; SQLite BEGIN IMMEDIATE serializes writers.
    await this.tx.exec(`UPDATE ${this.tx.table('sale_index')} SET "updatedAtMs"="updatedAtMs" WHERE "pCodeRef"=:reference`, { reference, store: this.store })
  }

  async refundKeyDiscarded(idempotencyKey: string): Promise<boolean> {
    // Catálogo primero: en Postgres una consulta fallida abortaría la transacción de la devolución (tenant sin cancelaciones).
    if (!await tableHasColumns(this.catalogProbe(), 'sale_cancellation_operations', ['refundKey', 'refundId', 'phase'])) return false
    // SQL directo: este repositorio trabaja sobre el TransactionPort de caja (sin modelos Sequelize) y lee la tabla de
    // otro módulo sin acoplarse a él, como `assertNotManagedByCancellation`.
    const rows = await this.tx.query<{ id: string }>(`SELECT "id" FROM ${this.tx.table('sale_cancellation_operations')}
      WHERE "idStore"=:store AND "refundKey"=:key AND "phase"='WITHDRAWN' AND "refundId" IS NULL LIMIT 1`,
    { store: this.store, key: idempotencyKey })

    return rows.length > 0
  }

  async loadSale(reference: string): Promise<RefundSaleSnapshot> {
    const sale = (await this.tx.query<SaleRow>(`SELECT o."stPId",o."pCodeRef",o."shoppingCartRefCode",o."totalProductsPrice",o."netTotal",o."taxEngineVersion"
      FROM ${(await saleViewsOf(this.tx)).orders} o
      JOIN ${this.tx.table('order_status_types')} status ON status."idStatus"=o."idStatus"
      WHERE o."idStore"=:store AND o."pCodeRef"=:reference AND status."state"=4 LIMIT 1`,
      { store: this.store, reference }))[0]

    ensure(sale, 'REFUND_SALE_NOT_FOUND', 'Venta no encontrada para este comercio')
    ensure(sale.netTotal !== null && sale.netTotal !== undefined,
      'REFUND_LEGACY_SALE', 'Esta venta no tiene un neto reconciliado; no se puede devolver automáticamente')
    const paid = await this.tx.query<SalePayment>(`SELECT * FROM ${this.tx.table('sale_payments')}
      WHERE "saleId"=:saleId AND "idStore"=:store AND "direction"='COLLECTION' AND "status"='CONFIRMED'
      ORDER BY "id" LIMIT ${MAX_PAYMENTS + 1}`, { saleId: sale.stPId, store: this.store })

    ensure(paid.length >= 1 && paid.length <= MAX_PAYMENTS, 'REFUND_PAYMENT_UNSUPPORTED',
      'Esta venta no tiene pagos originales confirmados que se puedan devolver')
    ensure(paid.every(({ paymentKind }) => ['CASH','CARD','BANK_TRANSFER','DIGITAL_WALLET','OTHER'].includes(paymentKind)),
      'REFUND_PAYMENT_UNSUPPORTED', 'Clasificación financiera inválida')
    const sold = await this.tx.query<SoldRow>(`SELECT c."shoppingCartId", c."pId" AS "soldPid",
      p."optionalProductId" AS "catalogProductId", p."pName", p."ProQuantity" AS "soldRecordedQuantity", c."cantProducts", c."priceProduct", c."free",
      p."taxCode", p."taxKind", p."taxRate", p."taxIncluded", p."taxBase", p."taxAmount"
      FROM ${(await saleViewsOf(this.tx)).carts} c
      JOIN ${(await saleViewsOf(this.tx)).sold} p ON p."pId"=c."pId"
      WHERE c."shoppingCartRefCode"=:cartRef AND c."idStore"=:store
      AND p."pCodeRef"=:reference AND p."idStore"=:store
      ORDER BY c."shoppingCartId" LIMIT ${MAX_SALE_LINES + 1}`,
      { store: this.store, cartRef: sale.shoppingCartRefCode, reference })

    ensure(sold.length > 0 && sold.length <= MAX_SALE_LINES, 'REFUND_SALE_INVALID', 'No se encontraron líneas vendidas válidas')
    // Cada línea del carrito debe tener su producto vendido de ESTA venta (pCodeRef e idStore). Si falta alguna, el bruto
    // de la cabecera ya no se puede reconstruir: se dice cuáles son en vez de fallar luego con un descuadre opaco.
    const [{ lines: cartLines }] = await this.tx.query<{ lines: number | string }>(`SELECT COUNT(*) AS "lines"
      FROM ${(await saleViewsOf(this.tx)).carts} WHERE "shoppingCartRefCode"=:cartRef AND "idStore"=:store`,
      { store: this.store, cartRef: sale.shoppingCartRefCode })

    ensure(Number(cartLines) === sold.length, 'REFUND_SALE_INVALID',
      'Hay líneas de la venta cuyo producto vendido no pertenece a esta venta (pCodeRef/idStore). Requiere conciliación antes de devolver',
      { reference, cartLines: Number(cartLines), soldLines: sold.length })
    // Bulk load all historical extras to avoid N+1 DB calls for large POS carts.
    type SoldExtraWithPid = SoldExtraRow & { pId: string }
    const allExtras = await this.tx.query<SoldExtraWithPid>(`SELECT "pId", "originalExPid", "extraPrice", "quantity"
      FROM ${(await saleViewsOf(this.tx)).extrasSold}
      WHERE "pId" IN (:ids) AND "pCodeRef"=:reference AND "idStore"=:store LIMIT 10001`,
      { ids: sold.map(s => s.soldPid), reference, store: this.store })

    ensure(allExtras.length <= 10000, 'REFUND_SALE_INVALID', 'Demasiados complementos vendidos')
    const bySoldId = new Map<string, SoldExtraWithPid[]>()

    for (const extra of allExtras) bySoldId.set(extra.pId, [...(bySoldId.get(extra.pId) ?? []), extra])
    const lines: SoldRefundLine[] = []
    const taxEngineVersion = sale.taxEngineVersion == null ? null : asSafeInt(sale.taxEngineVersion, 'Versión fiscal')

    for (const item of sold) {
      const soldQuantity = asSafeInt(item.cantProducts, 'Cantidad vendida')

      ensure(soldQuantity === asSafeInt(item.soldRecordedQuantity, 'Cantidad ProductSold'),
        'REFUND_SOLD_QUANTITY_MISMATCH', 'ProductSold y el carrito histórico no coinciden')
      ensure(soldQuantity > 0 && item.catalogProductId, 'REFUND_SALE_INVALID', 'Producto histórico sin identificador')
      const soldExtras = bySoldId.get(item.soldPid) ?? []
      const extras = soldExtras.map(e => ({ catalogExtraId: e.originalExPid,
        soldQuantity: asSafeInt(e.quantity, 'Cantidad del complemento') }))
      const isFree = active(item.free)
      // Igual que el motor de totales: la cortesía no cobra el producto principal, pero sus complementos sí se cobran.
      const extrasGross = soldExtras.reduce((sum, e) => sum + minorAmount(e.extraPrice) * BigInt(asSafeInt(e.quantity, 'Cantidad complemento')), 0n)
      const gross = (isFree ? 0n : minorAmount(item.priceProduct) * BigInt(soldQuantity)) + extrasGross

      lines.push({ lineId: item.shoppingCartId, soldProductId: item.soldPid, productName: item.pName,
        catalogProductId: item.catalogProductId, soldQuantity, grossMinor: gross, extras,
        // Solo ventas con versión fiscal: el snapshot persistido, nunca recalculado con el catálogo.
        tax: taxEngineVersion && taxEngineVersion >= 1 && item.taxCode != null && item.taxAmount != null && item.taxBase != null
          ? { taxCode: String(item.taxCode), rate: String(item.taxRate ?? '0'), included: active(item.taxIncluded) || item.taxIncluded === 'true',
            baseMinor: minorAmount(item.taxBase), taxMinor: minorAmount(item.taxAmount), perUnit: item.taxKind === 'PER_UNIT' }
          : null })
    }
    const payments = paid.map((original): RefundOriginalPayment => ({
      id: original.id, saleId: original.saleId, sessionId: original.sessionId,
      payId: original.payId, name: original.methodNameSnapshot,
      paymentKind: original.paymentKind as RefundOriginalPayment['paymentKind'],
      amountAppliedMinor: nonnegative(original.amountAppliedMinor),
      settlementAmountMinor: nonnegative(original.settlementAmountMinor),
      policySnapshot: original.policySnapshot
    }))

    return { id: sale.stPId, reference: sale.pCodeRef,
      grossMinor: minorAmount(sale.totalProductsPrice), netMinor: minorAmount(sale.netTotal), taxEngineVersion, lines,
      payment: payments.find(({ paymentKind }) => paymentKind === 'CASH') ?? payments[0], ...(payments.length > 1 ? { payments } : {}) }
  }

  /** Sonda del catálogo del comercio dentro de la transacción en curso. */
  private catalogProbe(): StockHistoryProbe {
    return { dialect: connect().getDialect(), schema: getTenantName(this.store), query: (sql, params) => this.tx.query(sql, params) }
  }

  private async withItems(rows: ExtendedRefund[]): Promise<StoredRefund[]> {
    if (!rows.length) return []
    const ids = rows.map(r => r.id)
    // Las columnas fiscales solo se nombran si el comercio las tiene; si la migración no corrió, la lectura
    // (listar, previsualizar, confirmar, cancelar) no falla y el reparto fiscal sale null.
    const fiscal = await tableHasColumns(this.catalogProbe(), 'sale_refund_items', REFUND_ITEM_TAX_COLUMNS)
      ? `,${REFUND_ITEM_TAX_COLUMNS.map(column => `"${column}"`).join(',')}` : ''
    const items = await this.tx.query<SaleRefundItem>(`SELECT "id","idStore","refundId","shoppingCartId","quantity","amountMinor","disposition"${fiscal}
      FROM ${this.tx.table('sale_refund_items')} WHERE "idStore"=:store AND "refundId" IN (:ids)
      ORDER BY "shoppingCartId","id"`, { store: this.store, ids })
    const byRefund = new Map<string, SaleRefundItem[]>()

    for (const item of items) {
      const collection = byRefund.get(item.refundId) ?? []
      // N1: reparto fiscal persistido de la línea (null en ventas sin versión fiscal); siempre como texto exacto.
      const text = (value: unknown): string | null => value == null ? null : String(value)

      collection.push({
        ...item, quantity: Number(item.quantity), amountMinor: String(item.amountMinor),
        taxCode: text(item.taxCode), taxRate: text(item.taxRate), taxBaseMinor: text(item.taxBaseMinor), taxAmountMinor: text(item.taxAmountMinor)
      })
      byRefund.set(item.refundId, collection)
    }
    // Solo las ventas mixtas tienen tramos; la tabla puede faltar en un comercio sin migrar.
    const legs = await tableHasColumns(this.catalogProbe(), 'sale_refund_legs', ['refundId', 'originalPaymentId']) ? await this.tx.query<SaleRefundLeg>(
      `SELECT "id","idStore","refundId","originalPaymentId","paymentKind","position","amountMinor","settlementMinor","paymentId"
      FROM ${this.tx.table('sale_refund_legs')} WHERE "idStore"=:store AND "refundId" IN (:ids) ORDER BY "refundId","position"`, { store: this.store, ids }) : []

    return rows.map(({ confirmationKey: _confirmationKey, confirmationHash: _confirmationHash,
      cancelKey: _cancelKey, cancelHash: _cancelHash, ...row }) => ({
      ...normalize(row), amountMinor: String(row.amountMinor), items: byRefund.get(row.id) ?? [],
      legs: legs.filter(leg => leg.refundId === row.id).map(leg => ({ ...leg, position: Number(leg.position), amountMinor: String(leg.amountMinor), settlementMinor: String(leg.settlementMinor) }))
    }))
  }

  async getRefund(refundId: string): Promise<StoredRefund | null> {
    const row = await find<ExtendedRefund>(this.tx, 'sale_refunds', this.store, 'id', refundId)

    return row ? (await this.withItems([row]))[0] : null
  }

  async findByKey(key: string): Promise<StoredRefund | null> {
    const row = await find<ExtendedRefund>(this.tx, 'sale_refunds', this.store, 'idempotencyKey', key)

    return row ? (await this.withItems([row]))[0] : null
  }

  async listSaleRefunds(saleId: string): Promise<StoredRefund[]> {
    const rows = await this.tx.query<ExtendedRefund>(`SELECT * FROM ${this.tx.table('sale_refunds')}
      WHERE "idStore"=:store AND "saleId"=:saleId ORDER BY "requestedAt","id" LIMIT 1001`,
      { store: this.store, saleId })

    ensure(rows.length <= 1000, 'REFUND_REPORT_LIMIT', 'La venta tiene demasiadas devoluciones')

    return this.withItems(rows)
  }

  async listPendingRefunds(limit: number): Promise<PendingRefundSummary[]> {
    // Columnas explícitas; índice por comercio y estado no requerido: pocas filas pendientes por diseño (una por venta).
    const rows = await this.tx.query<Record<string, unknown>>(`SELECT "id","saleId","saleReference","amountMinor","reason","requestedBy","requestedAt"
      FROM ${this.tx.table('sale_refunds')} WHERE "idStore"=:store AND "status"='PENDING_EXTERNAL' ORDER BY "requestedAt","id" LIMIT :limit`,
    { store: this.store, limit })

    return rows.map(row => ({
      id: String(row.id), saleId: String(row.saleId), saleReference: String(row.saleReference), amountMinor: String(row.amountMinor),
      reason: String(row.reason ?? ''), requestedBy: String(row.requestedBy), requestedAt: new Date(String(row.requestedAt)).toISOString()
    }))
  }

  async insertRefund(refund: SaleRefund, items: SaleRefundItem[], legs: SaleRefundLeg[] = []): Promise<void> {
    await insert(this.tx, 'sale_refunds', {
      ...refund, confirmationKey: null, confirmationHash: null, cancelKey: null, cancelHash: null
    })
    for (const item of items) await insert(this.tx, 'sale_refund_items', item as unknown as Record<string, unknown>)
    for (const leg of legs) await insert(this.tx, 'sale_refund_legs', leg as unknown as Record<string, unknown>)
    this.tx.markCashChanged?.('SALES')
  }

  async loadDecision(refundId: string) {
    return find<{status:SaleRefund['status'];confirmationKey:string|null;confirmationHash:string|null;cancelKey:string|null;cancelHash:string|null}>(
      this.tx, 'sale_refunds', this.store, 'id', refundId)
  }

  async markCompleted(refundId: string, info: {paymentId:string;confirmedBy:string;confirmedAt:string;externalReference:string|null;confirmationKey:string|null;confirmationHash:string|null}): Promise<void> {
    await this.tx.exec(`UPDATE ${this.tx.table('sale_refunds')} SET "status"='COMPLETED', "paymentId"=:paymentId,
      "confirmedBy"=:confirmedBy,"confirmedAt"=:confirmedAt,"externalReference"=:externalReference,
      "confirmationKey"=:confirmationKey,"confirmationHash"=:confirmationHash
      WHERE "id"=:id AND "idStore"=:store`, { ...info, id: refundId, store: this.store })
    this.tx.markCashChanged?.('SALES')
    await this.recordFiscalIntent(refundId)
  }

  /** Nota fiscal pendiente en el mismo commit de la devolución (outbox); expedirla ocurre después. */
  private async recordFiscalIntent(refundId: string): Promise<void> {
    if (!this.tx.transaction) return
    const refund = await find<{ saleReference: string }>(this.tx, 'sale_refunds', this.store, 'id', refundId)

    if (!refund) return
    // Carga diferida: los modelos fiscales se registran al importarse y este repositorio se usa también sin base conectada.
    const { recordFiscalIntent } = await import('@modules/electronic_invoicing/infrastructure/repositories/record-intent')

    this.fiscalPending = await recordFiscalIntent(this.store, this.tx.transaction as Transaction, { kind: 'REFUND', id: refundId, reference: refund.saleReference })
  }

  async markCancelled(refundId:string,info:{cancelledBy:string;cancelledAt:string;cancelReason:string;cancelKey:string;cancelHash:string}):Promise<void>{
    await this.tx.exec(`UPDATE ${this.tx.table('sale_refunds')} SET "status"='CANCELLED',
      "cancelledBy"=:cancelledBy,"cancelledAt"=:cancelledAt,"cancelReason"=:cancelReason,
      "cancelKey"=:cancelKey,"cancelHash"=:cancelHash WHERE "id"=:id AND "idStore"=:store`,
    { ...info, id: refundId, store: this.store })
    this.tx.markCashChanged?.('SALES')
  }

  private async insertPayment(refund: SaleRefund, original: RefundOriginalPayment, actorId: string,
    sessionId: string, externalReference: string | null, policySnapshot: string, physicalMinor?: bigint): Promise<string> {
    const payment = await this.insertPaymentRow(refund, original, actorId, sessionId, externalReference, policySnapshot, nonnegative(refund.amountMinor), physicalMinor)

    await this.postPayments(refund, payment)

    return payment.id
  }

  private async insertPaymentRow(refund: SaleRefund, original: RefundOriginalPayment, actorId: string, sessionId: string,
    externalReference: string | null, policySnapshot: string, amount: bigint, physicalMinor?: bigint, position = 0): Promise<SalePayment> {
    // Efectivo entregado; difiere del importe solo al revertir un cobro redondeado (delta = físico − importe).
    const physical = physicalMinor ?? amount
    const cash = original.paymentKind === 'CASH'
    const paymentId = randomUUID()
    const payment: SalePayment = {
      id: paymentId, idStore: this.store, saleId: refund.saleId, sessionId, payId: original.payId,
      paymentKind: original.paymentKind, methodNameSnapshot: text(original.name), direction: 'REFUND',
      status: 'CONFIRMED', confirmationSource: 'MANUAL_OPERATOR',
      amountAppliedMinor: amount.toString(), settlementAmountMinor: physical.toString(),
      cashTenderedMinor: cash ? physical.toString() : null, cashChangeMinor: cash ? '0' : null,
      roundingDeltaMinor: (physical - amount).toString(), originalPaymentId: original.id, externalReference,
      idempotencyKey: `refund:${refund.id}${position ? `:${position}` : ''}`, requestHash: refund.requestHash,
      actorId, confirmedAt: now(), createdAt: now(), policySnapshot
    }

    await insert(this.tx, 'sale_payments', payment as unknown as Record<string, unknown>)

    return payment
  }

  private async postPayments(refund: SaleRefund, payments: SalePayment | SalePayment[]): Promise<void> {
    // Same transaction as the refund: money, stock and accounting commit together.
    // TAX-2.5: el reparto base/impuesto persistido en la devolución (solo ventas con versión fiscal).
    const taxes = refund.taxEngineVersion != null ? await loadRefundTaxFacts(this.tx, this.store, refund.id) : null

    await recordRefundPayment(this.tx, this.store, payments, taxes)
  }

  async cashUnit(sessionId: string): Promise<bigint> {
    const session = await find<import('../../../cash_management/domain/entities/cash.entity').CashSession>(this.tx, 'cash_sessions', this.store, 'id', sessionId)

    ensure(session, 'REFUND_CASH_SESSION_REQUIRED', 'Selecciona una sesión de caja abierta')
    assertOpen(normalize(session))

    return nonnegative(policyOf(normalize(session)).rounding.unitMinor)
  }

  async assertCashDelivery(sessionId: string, actorId: string, amountMinor: bigint): Promise<void> {
    // Con el turno de la sesión: un cierre que empieza a la vez espera y ve la devolución pendiente, o esta lo ve cerrándose.
    const session = await lockSession(this.tx, this.store, sessionId)

    assertRefundCash(session, actorId, { amountMinor, unitMinor: nonnegative(policyOf(session).rounding.unitMinor), expectedBalanceMinor: nonnegative(session.expectedBalanceMinor) })
  }

  markCatalogChanged(): void {
    this.tx.markCashChanged?.('CATALOG')
  }

  /** Sesiones no cerradas del comercio con su caja física: base de getRefundCashOptions. */
  async listActiveCashSessions(): Promise<RefundCashSessionInfo[]> {
    const rows = await this.tx.query<CashSession & { registerName: string | null }>(`SELECT s.*, r."name" AS "registerName"
      FROM ${this.tx.table('cash_sessions')} s
      LEFT JOIN ${this.tx.table('cash_registers')} r ON r."id"=s."registerId" AND r."idStore"=s."idStore"
      WHERE s."idStore"=:store AND s."status"<>'CLOSED' ORDER BY s."openedAt", s."id" LIMIT 501`, { store: this.store })

    ensure(rows.length <= 500, 'REFUND_REPORT_LIMIT', 'Demasiadas cajas abiertas')

    return rows.map(row => {
      const { registerName, ...raw } = row
      const session = normalize(raw as CashSession)
      const policy = policyOf(session)

      return { id: session.id, registerId: session.registerId, registerName: registerName ?? null, status: session.status,
        openedBy: session.openedBy, expectedBalanceMinor: signedMinor(session.expectedBalanceMinor),
        unitMinor: nonnegative(policy.rounding.unitMinor), blindCountRequired: policy.blindCountRequired }
    })
  }

  async settleCash(refund: SaleRefund, original: RefundOriginalPayment, actorId: string, physicalOf?: (unitMinor: bigint) => bigint): Promise<string> {
    ensure(original.paymentKind === 'CASH', 'REFUND_WRONG_METHOD', 'La venta original no se cobró en efectivo')
    ensure(refund.cashSessionId, 'REFUND_CASH_SESSION_REQUIRED', 'Selecciona una sesión de caja abierta')
    const session = await lockSession(this.tx, this.store, refund.cashSessionId)

    assertRefundCash(session, actorId)
    const unit = nonnegative(policyOf(session).rounding.unitMinor)
    const amount = physicalOf ? physicalOf(unit) : nonnegative(refund.amountMinor)

    ensure(amount >= 0n && amount <= nonnegative(refund.amountMinor) + unit, 'REFUND_AMOUNT', 'Importe de devolución inválido')
    assertRefundCash(session, actorId, { amountMinor: amount, unitMinor: unit, expectedBalanceMinor: nonnegative(session.expectedBalanceMinor) })
    // Refund cash uses a current OPEN session; the sale's original session may already be CLOSED.
    const paymentId = await this.insertPayment(refund, original, actorId, session.id, null, session.policySnapshot, amount)

    if (amount > 0n) await postMovement(this.tx, session, { id: actorId, storeId: this.store }, {
      type: 'REFUND_CASH', direction: 'OUT', amountMinor: asMinor(amount), paymentId,
      idempotencyKey: `refund-move:${refund.id}`.slice(0,100),
      reason: `Devolución de venta ${refund.saleReference}: ${refund.reason}`.slice(0,1000),
      reference: refund.saleReference
    }, fingerprint({ refundId: refund.id, amount: amount.toString(), actorId }))
    this.tx.markCashChanged?.('SESSION', 'CATALOG')

    return paymentId
  }

  async settleExternal(refund: SaleRefund, original: RefundOriginalPayment, actorId: string,
    externalReference: string | null): Promise<string> {
    ensure(original.paymentKind !== 'CASH', 'REFUND_WRONG_METHOD', 'El efectivo no requiere confirmación externa')

    // Noncash refunds do not touch the cash register or create an artificial cash movement.
    return this.insertPayment(refund, original, actorId, original.sessionId, externalReference, original.policySnapshot)
  }

  async settleLegs(refund: SaleRefund, originals: readonly RefundOriginalPayment[], legs: readonly SaleRefundLeg[], actorId: string,
    externalReference: string | null): Promise<string> {
    const payments: SalePayment[] = []

    for (const leg of legs) {
      const original = originals.find(({ id }) => id === leg.originalPaymentId)

      ensure(original && original.paymentKind === leg.paymentKind, 'REFUND_PAYMENT_MISMATCH', 'El pago original de un tramo no corresponde a la venta')
      const amount = nonnegative(leg.amountMinor)
      const physical = nonnegative(leg.settlementMinor)
      let payment: SalePayment

      if (original.paymentKind === 'CASH') {
        ensure(refund.cashSessionId, 'REFUND_CASH_SESSION_REQUIRED', 'Selecciona una sesión de caja abierta')
        const session = await lockSession(this.tx, this.store, refund.cashSessionId)
        const unit = nonnegative(policyOf(session).rounding.unitMinor)

        assertRefundCash(session, refund.requestedBy, { amountMinor: physical, unitMinor: unit, expectedBalanceMinor: nonnegative(session.expectedBalanceMinor) })
        payment = await this.insertPaymentRow(refund, original, refund.requestedBy, session.id, null, session.policySnapshot, amount, physical, leg.position)
        if (physical > 0n) await postMovement(this.tx, session, { id: refund.requestedBy, storeId: this.store }, {
          type: 'REFUND_CASH', direction: 'OUT', amountMinor: asMinor(physical), paymentId: payment.id,
          idempotencyKey: `refund-move:${refund.id}:${leg.position}`,
          reason: `Devolución de venta ${refund.saleReference}: ${refund.reason}`.slice(0, 1000), reference: refund.saleReference
        }, fingerprint({ refundId: refund.id, position: leg.position, amount: physical.toString(), actorId: refund.requestedBy }))
        this.tx.markCashChanged?.('SESSION')
      } else {
        ensure(physical === amount, 'REFUND_AMOUNT', 'Un pago electrónico no se redondea')
        payment = await this.insertPaymentRow(refund, original, actorId, original.sessionId, externalReference, original.policySnapshot, amount, undefined, leg.position)
      }
      await this.tx.exec(`UPDATE ${this.tx.table('sale_refund_legs')} SET "paymentId"=:paymentId WHERE "id"=:id AND "idStore"=:store AND "paymentId" IS NULL`,
        { paymentId: payment.id, id: leg.id, store: this.store })
      payments.push(payment)
    }
    ensure(payments.length > 0, 'REFUND_AMOUNT', 'La devolución no tiene importe por devolver')
    await this.postPayments(refund, payments)

    return payments[0].id
  }

  private async increaseInventory(table: 'product_models' | 'products_extras', pk: 'pId' | 'exPid',
    catalogId: string, amount: number, refund: SaleRefund, origin: { docRef: string, meta: Record<string, unknown> }, kind: 'PRODUCT' | 'EXTRA'): Promise<void> {
    if (!amount) return
    await this.tx.exec(`UPDATE ${this.tx.table(table)} SET "stock"="stock" WHERE "${pk}"=:id AND "idStore"=:store`,
      { id: catalogId, store: this.store })
    const record = (await this.tx.query<StockRow>(`SELECT "stock","manageStock","previousStock"
      FROM ${this.tx.table(table)} WHERE "${pk}"=:id AND "idStore"=:store LIMIT 1`,
      { id: catalogId, store: this.store }))[0]

    ensure(record, 'REFUND_STOCK_MISSING', 'El producto de inventario original ya no existe')
    const meta = { ...origin.meta, saleId: refund.saleId, kind }

    if (!active(record.manageStock)) {
      // Producto o complemento sin control de inventario (la línea trae otra unidad que sí: `blockOf`): no mueve existencias ni costo. Queda la fila en 0 (como en la venta,
      // StockService) para que la conciliación de la devolución sepa que no se esperaba reintegro.
      await insert(this.tx, 'stock_history', {
        id: randomUUID(), pId: catalogId, delta: 0, type: 'RESTOCK', meta: JSON.stringify({ ...meta, bypassed: true }),
        ...await stockHistorySourceRow(this.catalogProbe(), { type: 'REFUND', id: refund.id }),
        createdAt: now(), updatedAt: now()
      })

      return
    }
    const old = asSafeInt(record.stock, 'Stock')
    const next = old + amount

    ensure(Number.isSafeInteger(next) && next <= 2147483647, 'REFUND_STOCK_RANGE', 'Stock fuera de rango')
    await this.tx.exec(`UPDATE ${this.tx.table(table)} SET "stock"=:next,"previousStock"=:old
      WHERE "${pk}"=:id AND "idStore"=:store`, { next, old, id: catalogId, store: this.store })
    // Availability changed: outbox row in the refund transaction (published after commit by the relay).
    await new InventoryLedger(this.tx, this.store).enqueue([{ unitType: kind, unitId: catalogId }])
    this.stockChanged = true
    // Same stock_history RESTOCK type as StockService; enriched with immutable refund identity.
    const movementId = randomUUID()

    await insert(this.tx, 'stock_history', {
      id: movementId, pId: catalogId, delta: amount, type: 'RESTOCK',
      meta: JSON.stringify(meta),
      // 2.4: documento de origen del reintegro. Las columnas solo se nombran si el `stock_history` del comercio
      // las tiene (migración 20261201172100); si faltan, la fila queda sin origen y la devolución no falla.
      ...await stockHistorySourceRow(this.catalogProbe(), { type: 'REFUND', id: refund.id }),
      createdAt: now(), updatedAt: now()
    })
    // F11: reintegro al costo congelado de la venta (Dr 1435 / Cr 6135), misma transacción que la devolución.
    if (this.tx.transaction) {
      // Carga diferida: los modelos de valoración solo se cargan cuando hay transacción real (no en pruebas unitarias).
      const { SaleCosting } = require('@modules/inventory_valuation/application/sale-costing') as typeof import('@modules/inventory_valuation/application/sale-costing')

      await new SaleCosting(this.store, this.tx.transaction as Transaction).restore(this.tx, {
        saleId: refund.saleId, unit: { unitType: kind, unitId: catalogId }, qty: amount, docRef: origin.docRef,
        actorId: refund.confirmedBy ?? refund.requestedBy, accountingDate: bogotaDate()
      })
      // Procedencia: las unidades vuelven a los lotes de los que salió esta venta.
      const { InventoryLots } = require('@modules/stock/infrastructure/lots/inventory-lots') as typeof import('@modules/stock/infrastructure/lots/inventory-lots')

      await new InventoryLots(this.store, this.tx.transaction as Transaction).apply({
        unit: { unitType: kind, unitId: catalogId }, delta: amount, movementId, source: { type: 'REFUND', id: refund.id }, meta, hint: { saleRef: refund.saleReference }
      })
    }
  }

  async lockInventory(lines: readonly SoldRefundLine[]): Promise<void> {
    // Mismo orden en toda transacción (productos y luego complementos, cada uno por id): dos devoluciones
    // con líneas en orden distinto ya no se esperan en cruz. Reintegro y kardex siguen el orden de los ítems.
    const products = [...new Set(lines.map(line => line.catalogProductId))].sort()
    const extras = [...new Set(lines.flatMap(line => line.extras.map(extra => extra.catalogExtraId)).filter(Boolean))].sort()

    for (const id of products) await this.tx.exec(`UPDATE ${this.tx.table('product_models')} SET "stock"="stock"
      WHERE "pId"=:id AND "idStore"=:store`, { id, store: this.store })
    for (const id of extras) await this.tx.exec(`UPDATE ${this.tx.table('products_extras')} SET "stock"="stock"
      WHERE "exPid"=:id AND "idStore"=:store`, { id, store: this.store })
  }

  async restockBlocks(units: readonly RestockUnit[]): Promise<RestockBlock[]> {
    const blocks: RestockBlock[] = []

    for (const [kind, table, pk] of [['PRODUCT', 'product_models', 'pId'], ['EXTRA', 'products_extras', 'exPid']] as const) {
      const ids = [...new Set(units.filter(unit => unit.kind === kind).map(unit => unit.id))]

      if (!ids.length) continue
      // Diagnóstico de solo lectura sin filtro de tienda: distingue «de otro comercio» de «no existe».
      // La decisión es la misma de increaseInventory: solo cuenta la fila con el idStore del comercio.
      const rows = await this.tx.query<{ id: string; idStore: string; manageStock: boolean | number | string }>(
        `SELECT "${pk}" AS "id","idStore","manageStock" FROM ${this.tx.table(table)} WHERE "${pk}" IN (:ids)`, { ids })

      for (const id of ids) {
        const found = rows.filter(row => String(row.id) === id)
        const own = found.find(row => row.idStore === this.store)
        const reason = own ? (active(own.manageStock) ? null : 'UNMANAGED') : found.length ? 'OTHER_STORE' : 'MISSING'

        if (reason) blocks.push({ kind, id, reason })
      }
    }

    return blocks
  }

  async restoreStock(refund: SaleRefund, sold: SoldRefundLine,
    item: SaleRefundItem, previouslyReservedQty: number): Promise<void> {
    const origin = { docRef: `${refund.id}:${item.id}`, meta: { reason: 'SALE_REFUND', refundId: refund.id, refundItemId: item.id } }

    await this.increaseInventory('product_models', 'pId', sold.catalogProductId,
      item.quantity, refund, origin, 'PRODUCT')
    // Sold extra quantities are ABSOLUTE across the sold line; cumulative floors preserve conservation.
    const aggregated = new Map<string, number>()

    for (const extra of sold.extras) {
      ensure(extra.catalogExtraId, 'REFUND_EXTRA_MISSING', 'Complemento histórico sin identificador')
      const qty = extraDelta(extra.soldQuantity, sold.soldQuantity, previouslyReservedQty, item.quantity)

      aggregated.set(extra.catalogExtraId, (aggregated.get(extra.catalogExtraId) ?? 0) + qty)
    }
    for (const [exPid, quantity] of aggregated) await this.increaseInventory('products_extras', 'exPid',
      exPid, quantity, refund, origin, 'EXTRA')
  }

  /**
   * Lo que vuelve al corregir una venta y la devolución no reintegra por sí sola: insumos del plato que sigue y complementos
   * que el reparto por unidades dejó fuera. En el kardex es una devolución, no una reposición.
   */
  async restoreForCorrection(refund: SaleRefund, input: { kind: 'PRODUCT' | 'EXTRA'; catalogId: string; quantity: number; reference: string }): Promise<void> {
    await this.increaseInventory(input.kind === 'PRODUCT' ? 'product_models' : 'products_extras', input.kind === 'PRODUCT' ? 'pId' : 'exPid', input.catalogId, input.quantity, refund,
      { docRef: input.reference, meta: { reason: 'SALE_REFUND', correction: input.reference } }, input.kind)
  }
}

/** One CashRepository, one tenant schema, one transaction for payments, stock and money. */
export class SequelizeSaleRefundsRepository implements SaleRefundsRepository {
  readonly idStore: string

  private readonly cash: CashRepository

  constructor(storeId: string, cashRepository?: CashRepository) {
    this.idStore = storeId
    this.cash = cashRepository ?? new SequelizeCashRepository(storeId)
    ensure(this.cash.idStore === storeId, 'REFUND_TENANT_MISMATCH', 'Repositorio de otro comercio')
  }

  /** Única salida de devoluciones y cancelaciones: si reintegró existencias, avisa tras el commit como una venta. */
  async transaction<T>(fn: (work: RefundWork) => Promise<T>): Promise<T> {
    let stockChanged = false
    let fiscalPending = false
    const result = await this.cash.transaction(async tx => {
      const unit = new SqlRefundUnit(tx, this.idStore)
      const value = await fn(unit)

      stockChanged = unit.stockChanged
      fiscalPending = unit.fiscalPending

      return value
    })

    if (stockChanged) scheduleInventoryFlush(this.idStore)
    if (fiscalPending) scheduleFiscal(this.idStore)

    return result
  }

  read<T>(fn: (work: RefundWork) => Promise<T>): Promise<T> {
    const run = (tx: TransactionPort) => fn(new SqlRefundUnit(tx, this.idStore))

    return this.cash.read ? this.cash.read(run) : this.cash.transaction(run)
  }
}
