/** @jest-environment node */
import type { SaleSettlement } from 'exact-cart-totals'
import type { TransactionPort } from '../../../cash_management/domain/repositories/cash.repository'
import { recordSplitPayments, type PreparedPayment } from './register-sale-payment'

jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: jest.fn() }))

/** PAY-3: guards of a split payment, all checked before anything is written. */
const tx = { table: (n: string) => n, query: jest.fn(), exec: jest.fn() } as unknown as TransactionPort
const settlement = { checkoutTotal: '5000.00' } as unknown as SaleSettlement
const prepared = (payId: string, kind: string, amountApplied: string, idempotencyKey = `k-${payId}`) => ({
  session: { id: 's1' }, actor: { id: 'u1', storeId: 'st1' }, hash: 'h', reference: null,
  method: { payId, name: payId, financialKind: kind }, input: { methodId: payId, amountApplied, idempotencyKey, confirmed: true }
}) as unknown as PreparedPayment
const code = (p: Promise<unknown>) => p.then(() => 'OK', (e: { code?: string }) => e.code)

describe('recordSplitPayments guards', () => {
  afterEach(() => expect(tx.query).not.toHaveBeenCalled())
  it.each([
    ['un solo medio', [prepared('card', 'CARD', '5000.00')], 0, 'PAYMENT_SPLIT_INVALID'],
    ['importe cero', [prepared('cash', 'CASH', '5000.00'), prepared('card', 'CARD', '0.00')], 0, 'INVALID_ZERO_PAYMENT'],
    ['suma distinta del total', [prepared('cash', 'CASH', '2000.00'), prepared('card', 'CARD', '2000.00')], 0, 'PAYMENT_AMOUNT_MISMATCH'],
    ['medio repetido', [prepared('card', 'CARD', '2000.00', 'a'), prepared('card', 'CARD', '3000.00', 'b')], 0, 'PAYMENT_METHOD_DUPLICATED'],
    ['llave repetida', [prepared('cash', 'CASH', '2000.00', 'a'), prepared('card', 'CARD', '3000.00', 'a')], 0, 'PAYMENT_METHOD_DUPLICATED'],
    ['dos medios en efectivo', [prepared('cash', 'CASH', '2000.00'), prepared('cash2', 'CASH', '3000.00')], 0, 'PAYMENT_CASH_SPLIT'],
    ['vuelto sin efectivo', [prepared('card', 'CARD', '2000.00'), prepared('nequi', 'BANK_TRANSFER', '3000.00')], 100, 'NON_CASH_CHANGE']
  ])('%s → %s', async (_name, payments, change, expected) => {
    expect(await code(recordSplitPayments(tx, payments, 'sale-1', '5000.00', change, settlement))).toBe(expected)
  })
})
