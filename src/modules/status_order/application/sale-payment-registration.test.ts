/** @jest-environment node */
import { find } from '../../cash_management/application/use-cases/cash-operations'
import type { CashRepository, TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import { CashError } from '../../cash_management/domain/services/cash-money'
import { PaymentPolicyError } from '../../cash_management/domain/session-payment-policy'
import {
 assertSaleReplay, preparePayment, recordPayment, recordSplitPayments
} from '../../payments/application/use-cases/register-sale-payment'
import {
 type FinancialSaleRequest, SalePaymentRegistration, type SessionPaymentAuthorizer,SPLIT_PAYMENTS
} from './sale-payment-registration'

jest.mock('../../cash_management/application/use-cases/cash-operations', () => ({ find: jest.fn() }))
jest.mock('../../payments/application/use-cases/register-sale-payment', () => ({
  assertSaleReplay: jest.fn(), preparePayment: jest.fn(), recordPayment: jest.fn(), recordSplitPayments: jest.fn()
}))

const actor = { id: 'operator-1', storeId: 'store-1' }
const identity = { stPId: 'sale-1', idStore: actor.storeId, pCodeRef: 'T-123' }
const request: FinancialSaleRequest & { input: Array<{ pId: string }> } = {
  pCodeRef: identity.pCodeRef, payId: 'mastercard', cashSessionId: 'session-1', input: [{ pId: 'product-1' }],
  paymentInput: { methodId: 'mastercard', amountApplied: '5000.00', idempotencyKey: 'payment:T-123', confirmed: true }
}
const settlement = { classification: 'UNKNOWN', checkoutTotal: '5000.00' } as unknown as import('exact-cart-totals').SaleSettlement
const prepared = { session: { id: 'session-1' }, method: { payId: 'mastercard' } }
const evidence = { direction: 'COLLECTION', actorId: actor.id, sessionId: request.cashSessionId, payId: request.payId }

function fixture() {
  const tx: TransactionPort = {
    table: name => name,
    query: async <T>() => [] as T[],
    exec: async () => undefined,
    // The sale header now comes from the sale-records port; it delegates to the mocked lookup.
    sales: {
      headerByReference: async (_tx: unknown, store: string, reference: string) => {
        const row = await (find as jest.Mock)(_tx, 'sale_index', store, 'pCodeRef', reference) as { stPId: string, pCodeRef: string } | null

        return row ? { stPId: row.stPId, pCodeRef: row.pCodeRef, netTotal: null, totalProductsPrice: null, shoppingCartRefCode: '' } : null
      }
    } as never
  }
  const transaction = { token: 'existing-sequelize-transaction' }
  const repository: CashRepository = {
    idStore: actor.storeId,
    bind: jest.fn(() => tx),
    read: async fn => fn(tx),
    transaction: async fn => fn(tx)
  }
  const authorizer: SessionPaymentAuthorizer = { execute: jest.fn(async () => undefined) }

  return { tx, transaction, repository, authorizer, flow: new SalePaymentRegistration(repository, actor, request, authorizer) }
}

describe('SalePaymentRegistration', () => {
  beforeEach(() => jest.resetAllMocks())

  describe('PAY-3 pago mixto', () => {
    const cash = { methodId: 'cash', amountApplied: '2000.00', cashTendered: '2000.00', expectedChange: '0.00', idempotencyKey: 'payment:T-123', confirmed: true }
    const card = { methodId: 'mastercard', amountApplied: '3000.00', idempotencyKey: 'payment:T-123:2', confirmed: true, authorizationReference: 'AUT-1' }
    const split = { ...request, payId: 'cash', paymentInput: null, paymentInputs: [cash, card] }
    const enabled = { splitPayments: true }

    it('N22: the production value is frozen and enabled', () => {
      expect(Object.isFrozen(SPLIT_PAYMENTS)).toBe(true)
      expect(SPLIT_PAYMENTS.enabled).toBe(true)
      expect(() => { (SPLIT_PAYMENTS as { enabled: boolean }).enabled = false }).toThrow(TypeError)
    })

    it('H6: with the gate closed a split is rejected before touching any payment', () => {
      const { repository, authorizer } = fixture()

      expect(() => new SalePaymentRegistration(repository, actor, split, authorizer, { splitPayments: false }))
        .toThrow(expect.objectContaining({ code: 'PAYMENT_SPLIT_NOT_ENABLED' }))
      expect(preparePayment).not.toHaveBeenCalled()
    })

    it('prepares and authorizes every method; records them together', async () => {
      const { repository, authorizer, transaction, tx } = fixture()
      const flow = new SalePaymentRegistration(repository, actor, split, authorizer, enabled)
      const first = { session: { id: 'session-1' }, method: { payId: 'cash' } }
      const second = { session: { id: 'session-1' }, method: { payId: 'mastercard' } }

      ;(preparePayment as jest.Mock).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
      await flow.record(await flow.prepare(transaction), 'sale-1', '5000.00', 0, settlement)
      expect(preparePayment).toHaveBeenNthCalledWith(1, tx, actor, 'session-1', 'cash', cash, split)
      expect(preparePayment).toHaveBeenNthCalledWith(2, tx, actor, 'session-1', 'mastercard', card, split)
      expect((authorizer.execute as jest.Mock).mock.calls.map(([x]) => x.payId)).toEqual(['cash', 'mastercard'])
      expect(recordSplitPayments).toHaveBeenCalledWith(tx, [first, second], 'sale-1', '5000.00', 0, settlement)
      expect(recordPayment).not.toHaveBeenCalled()
    })

    it.each([[[cash]], [[]], [[cash, card, card, card, card]]])('rejects a split that is not 2–4 methods', inputs => {
      const { repository, authorizer } = fixture()

      expect(() => new SalePaymentRegistration(repository, actor, { ...split, paymentInputs: inputs }, authorizer, enabled)).toThrow('pago mixto')
    })

    it('rejects a split whose first payment differs from paymentInput', () => {
      const { repository, authorizer } = fixture()

      expect(() => new SalePaymentRegistration(repository, actor, { ...split, paymentInput: card }, authorizer, enabled)).toThrow('pago mixto')
    })

    it('verifies the evidence of every payment on replay', async () => {
      const { repository, authorizer } = fixture()
      const flow = new SalePaymentRegistration(repository, actor, split, authorizer, enabled)

      ;(find as jest.Mock).mockResolvedValue(identity)
      ;(assertSaleReplay as jest.Mock).mockResolvedValueOnce({ ...evidence, payId: 'cash' }).mockResolvedValueOnce({ ...evidence, payId: 'other' })
      await expect(flow.findVerifiedReplay()).rejects.toThrow('evidencia de pago no coincide')
      expect(assertSaleReplay).toHaveBeenCalledTimes(2)
    })
  })

  it('rejects a controlled checkout without explicit payment evidence', () => {
    const { repository, authorizer } = fixture()

    expect(() => new SalePaymentRegistration(repository, actor, { ...request, paymentInput: undefined }, authorizer))
      .toThrow('Confirma el pago')
  })

  it('rejects a repository and actor belonging to different tenants', () => {
    const { repository, authorizer } = fixture()

    expect(() => new SalePaymentRegistration(repository, { ...actor, storeId: 'other' }, request, authorizer))
      .toThrow('Comercio inválido')
  })

  it('prepares and records payment using the caller transaction and entire original request', async () => {
    const { flow, repository, transaction, tx } = fixture()
    const payment = { ...prepared, token: 'prepared' }

    ;(preparePayment as jest.Mock).mockResolvedValue(payment)
    await flow.record(await flow.prepare(transaction), 'sale-1', '5000.00', 0, settlement)
    expect(repository.bind).toHaveBeenCalledWith(transaction)
    expect(preparePayment).toHaveBeenCalledWith(tx, actor, request.cashSessionId, request.payId, request.paymentInput, request)
    expect(recordPayment).toHaveBeenCalledWith(tx, payment, 'sale-1', '5000.00', 0, settlement)
  })

  it('propagates persistence failure so the outer transaction can roll back', async () => {
    const { flow, transaction } = fixture()

    ;(preparePayment as jest.Mock).mockResolvedValue(prepared)
    ;(recordPayment as jest.Mock).mockRejectedValue(new Error('insert failed'))
    await expect(flow.record(await flow.prepare(transaction), 'sale-1', '5000.00', 0, settlement)).rejects.toThrow('insert failed')
  })

  it('does not persist payment before the sale has an identifier', async () => {
    const { flow, transaction } = fixture()

    ;(preparePayment as jest.Mock).mockResolvedValue(prepared)
    await expect(flow.record(await flow.prepare(transaction), undefined, '5000.00', 0, settlement)).rejects.toThrow('identificador')
    expect(recordPayment).not.toHaveBeenCalled()
  })

  it('returns null only when the sale is not found', async () => {
    const { flow } = fixture()

    ;(find as jest.Mock).mockResolvedValue(null)
    await expect(flow.findVerifiedReplay()).resolves.toBeNull()
    expect(assertSaleReplay).not.toHaveBeenCalled()
  })

  it('returns existing sale only after verifying payment evidence and original request fingerprint', async () => {
    const { flow, tx } = fixture()

    ;(find as jest.Mock).mockResolvedValue(identity)
    ;(assertSaleReplay as jest.Mock).mockResolvedValue(evidence)
    await expect(flow.findVerifiedReplay()).resolves.toEqual(identity)
    expect(find).toHaveBeenCalledWith(tx, 'sale_index', actor.storeId, 'pCodeRef', request.pCodeRef)
    expect(assertSaleReplay).toHaveBeenCalledWith(tx, actor, identity.stPId, request, request.paymentInput)
    expect(recordPayment).not.toHaveBeenCalled()
  })

  it('never verifies a historical sale missing payment evidence', async () => {
    const { flow } = fixture()

    ;(find as jest.Mock).mockResolvedValue(identity)
    ;(assertSaleReplay as jest.Mock).mockRejectedValue(new Error('PAYMENT_EVIDENCE_REQUIRED'))
    await expect(flow.findVerifiedReplay()).rejects.toThrow('PAYMENT_EVIDENCE_REQUIRED')
    expect(recordPayment).not.toHaveBeenCalled()
  })

  it.each([{ sessionId: 'different' }, { actorId: 'different' }, { payId: 'different' }, { direction: 'REFUND' }])(
    'rejects incompatible replay evidence %j', async changed => {
      const { flow } = fixture()

      ;(find as jest.Mock).mockResolvedValue(identity)
      ;(assertSaleReplay as jest.Mock).mockResolvedValue({ ...evidence, ...changed })
      await expect(flow.findVerifiedReplay()).rejects.toThrow('evidencia de pago no coincide')
    }
  )

  it('does not turn database read failure into a missing sale', async () => {
    const { flow } = fixture()

    ;(find as jest.Mock).mockRejectedValue(new Error('database unavailable'))
    await expect(flow.findVerifiedReplay()).rejects.toThrow('database unavailable')
  })

  it('rejects construction without a payment authorizer', () => {
    const { repository } = fixture()

    expect(() => new SalePaymentRegistration(repository, actor, request, undefined as unknown as SessionPaymentAuthorizer))
      .toThrow('autorización del medio de pago')
  })

  it('authorizes the method against the session inside the caller transaction', async () => {
    const { flow, authorizer, transaction, tx } = fixture()

    ;(preparePayment as jest.Mock).mockResolvedValue(prepared)
    await flow.prepare(transaction)
    expect(authorizer.execute).toHaveBeenCalledWith({ storeId: actor.storeId, sessionId: 'session-1', payId: 'mastercard', transaction: tx })
  })

  it('translates a policy denial into PAYMENT_METHOD_NOT_ALLOWED', async () => {
    const { flow, authorizer, transaction } = fixture()

    ;(preparePayment as jest.Mock).mockResolvedValue(prepared)
    ;(authorizer.execute as jest.Mock).mockRejectedValue(new PaymentPolicyError('Medio no permitido en esta sesión'))
    const error = await flow.prepare(transaction).catch(e => e)

    expect(error).toBeInstanceOf(CashError)
    expect(error).toMatchObject({ code: 'PAYMENT_METHOD_NOT_ALLOWED', message: 'Medio no permitido en esta sesión' })
  })

  it('does not present a storage failure as a payment rejection', async () => {
    const { flow, authorizer, transaction } = fixture()

    ;(preparePayment as jest.Mock).mockResolvedValue(prepared)
    ;(authorizer.execute as jest.Mock).mockRejectedValue(new Error('database unavailable'))
    const error = await flow.prepare(transaction).catch(e => e)

    expect(error).not.toBeInstanceOf(CashError)
    expect(error.message).toBe('database unavailable')
  })
})
