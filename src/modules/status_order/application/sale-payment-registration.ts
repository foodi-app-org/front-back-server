import type { Actor } from '../../cash_management/application/use-cases/cash-operations'
import { CashError, requireRule } from '../../cash_management/domain/services/cash-money'
import { PaymentPolicyError } from '../../cash_management/domain/session-payment-policy'
import type { CashRepository, TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import {
  assertSaleReplay,
  preparePayment,
  recordPayment,
  recordSplitPayments,
  type PreparedPayment
} from '../../payments/application/use-cases/register-sale-payment'
import type { SalePaymentInput } from '../../payments/domain/entities/sale-payment.entity'
import type { SaleSettlement } from 'exact-cart-totals'
import { salesOf } from '../domain/ports/sale-records.port'

export type FinancialSaleRequest = {
  pCodeRef: string
  payId: string
  cashSessionId?: string | null
  paymentInput?: SalePaymentInput | null
  /** PAY-3: pago mixto (2+ medios). Sin él, la venta se cobra solo con paymentInput. */
  paymentInputs?: SalePaymentInput[] | null
}

type ExistingSaleIdentity = { stPId: string; idStore: string; pCodeRef: string }

/**
 * Port used by sale orchestration. Cash Management supplies the implementation.
 * All reads must share the caller's existing transaction (no nested transaction).
 */
export interface SessionPaymentAuthorizer {
  execute(input: {
    storeId: string
    sessionId: string
    payId: string
    transaction: TransactionPort
  }): Promise<void>
}

/**
 * PAY-3 gate (H6). Mixed payments (`paymentInputs` with 2+ methods) are implemented
 * (recordSplitPayments + one collection entry) but DISABLED: sales_refunds requires exactly one
 * original payment (REFUND_PAYMENT_UNSUPPORTED) and the collection entry's sourceId is the first
 * payment's id. Enable only after refunds/cancellations handle several payments. Frozen production
 * value (N22): nothing can enable it at runtime. Tests exercise the split path through the
 * constructor's internal `options.splitPayments`, never by mutating this value.
 */
export const SPLIT_PAYMENTS: Readonly<{ enabled: boolean }> = Object.freeze({ enabled: false })

/** Application-level orchestration. No GraphQL, Sequelize or monetary math here. */
export class SalePaymentRegistration {
  constructor(
    private readonly repository: CashRepository,
    private readonly actor: Actor,
    private readonly request: FinancialSaleRequest,
    private readonly paymentAuthorizer: SessionPaymentAuthorizer,
    /** Internal (tests only): the production factory never passes it, so the frozen default applies. */
    options: { splitPayments?: boolean } = {}
  ) {
    requireRule(repository.idStore === actor.storeId, 'FORBIDDEN', 'Comercio inválido')
    requireRule(request.cashSessionId && (request.paymentInput || request.paymentInputs),
      'PAYMENT_EVIDENCE_REQUIRED', 'Confirma el pago y selecciona una sesión de caja')
    requireRule(paymentAuthorizer && typeof paymentAuthorizer.execute === 'function',
      'PAYMENT_AUTHORIZATION_REQUIRED', 'No está disponible la autorización del medio de pago')
    const split = request.paymentInputs
    // H6: the split path stays behind this gate until refunds and cancellations support mixed sales.
    requireRule(split == null || split.length <= 1 || (options.splitPayments ?? SPLIT_PAYMENTS.enabled), 'PAYMENT_SPLIT_NOT_ENABLED',
      'El pago mixto aún no está habilitado: las devoluciones y anulaciones de ventas mixtas no están soportadas')
    requireRule(split == null || (Array.isArray(split) && split.length >= 2 && split.length <= 4 &&
      (request.paymentInput == null || request.paymentInput.idempotencyKey === split[0]?.idempotencyKey)),
    'PAYMENT_SPLIT_INVALID', 'Un pago mixto requiere entre dos y cuatro medios, empezando por el principal')
  }

  /** One input per payment; the first one is the sale's main method (payId). */
  private inputs (): SalePaymentInput[] {
    return this.request.paymentInputs ?? [this.request.paymentInput as SalePaymentInput]
  }

  /** Do not use the legacy lookup, which can mask storage errors as not found. */
  async findVerifiedReplay(): Promise<ExistingSaleIdentity | null> {
    const read = async (tx: TransactionPort) => {
      const header = await salesOf(tx).headerByReference(tx, this.actor.storeId, this.request.pCodeRef)
      if (!header) return null
      const sale = { stPId: header.stPId, idStore: this.actor.storeId, pCodeRef: header.pCodeRef } as ExistingSaleIdentity
      requireRule(sale.stPId && sale.idStore === this.actor.storeId && sale.pCodeRef === this.request.pCodeRef,
        'IDEMPOTENCY_CONFLICT', 'La referencia de venta no coincide')
      for (const [index, input] of this.inputs().entries()) {
        const payment = await assertSaleReplay(tx, this.actor, sale.stPId, this.request, input)
        requireRule(payment.direction === 'COLLECTION' && payment.sessionId === this.request.cashSessionId &&
          payment.payId === (index === 0 ? this.request.payId : input.methodId) && payment.actorId === this.actor.id,
        'IDEMPOTENCY_CONFLICT', 'La evidencia de pago no coincide con el intento original')
      }
      return sale
    }
    return this.repository.read ? this.repository.read(read) : this.repository.transaction(read)
  }

  /**
   * Invoked by registerSalesStore INSIDE its managed Sequelize transaction.
   * The financial module must never commit separately.
   * Order of operations is important: first lock/validate payment; then enforce
   * session policy; only then can status_order write inventory and sale rows.
   */
  async prepare(transaction: unknown): Promise<{ tx: TransactionPort; payment: PreparedPayment; payments: PreparedPayment[] }> {
    const tx = this.repository.bind(transaction)
    const payments: PreparedPayment[] = []
    for (const [index, input] of this.inputs().entries()) {
      // The first input must match the sale's main method (payId); the rest carry their own.
      payments.push(await this.authorize(tx, await preparePayment(tx, this.actor, this.request.cashSessionId,
        index === 0 ? this.request.payId : input?.methodId, input, this.request)))
    }
    return { tx, payment: payments[0], payments }
  }

  private async authorize(tx: TransactionPort, payment: PreparedPayment): Promise<PreparedPayment> {
    try {
      await this.paymentAuthorizer.execute({
        storeId: this.actor.storeId,
        sessionId: payment.session.id,
        payId: payment.method.payId,
        transaction: tx
      })
    } catch (error) {
      // Translate ONLY domain denials. Storage/network failures remain ambiguous
      // and must NOT be presented as a definitive payment rejection.
      if (error instanceof PaymentPolicyError) {
        throw new CashError('PAYMENT_METHOD_NOT_ALLOWED', error.message)
      }
      throw error
    }

    return payment
  }

  async record(prepared: Awaited<ReturnType<SalePaymentRegistration['prepare']>>,
    saleId: string | null | undefined, checkoutTotal: unknown, headerChange: unknown,
    settlement: SaleSettlement): Promise<void> {
    requireRule(saleId, 'SALE_ID_REQUIRED', 'No se encontró el identificador de la venta')
    if (prepared.payments.length > 1) {
      await recordSplitPayments(prepared.tx, prepared.payments, saleId, checkoutTotal, headerChange, settlement)
    } else {
      await recordPayment(prepared.tx, prepared.payment, saleId, checkoutTotal, headerChange, settlement)
    }
    // A new concluded sale changes the day's indicators; signalled after commit.
    prepared.tx.markCashChanged?.('SALES')
  }
}
