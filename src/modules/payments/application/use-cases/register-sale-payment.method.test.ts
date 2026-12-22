/** @jest-environment node */
import type { TransactionPort } from '../../../cash_management/domain/repositories/cash.repository'
import { preparePayment } from './register-sale-payment'

jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: jest.fn() }))

/** E6-07: un medio inexistente o inactivo no se reporta como «sin clasificar». */
const SESSION = { id: 'sess-1', status: 'OPEN', openedBy: 'u1', version: 1 }
const transaction = (method: unknown, previous: unknown = null): TransactionPort => ({
  table: (n: string) => n,
  exec: jest.fn(),
  query: jest.fn(async (sql: string) => {
    if (sql.includes('sale_payments')) return previous ? [previous] : []
    if (sql.includes('payment_methods')) return method ? [method] : []
    if (sql.includes('cash_sessions')) return [SESSION]

    return []
  })
}) as unknown as TransactionPort
const input = { methodId: 'pay-1', amountApplied: '1000.00', idempotencyKey: 'payment:T-1', confirmed: true }
const code = (p: Promise<unknown>) => p.then(() => 'OK', (e: { code?: string }) => e.code)
const actor = { id: 'u1', storeId: 'st1' } as never

describe('preparePayment: medio de pago', () => {
  it('inexistente o inactivo → PAYMENT_METHOD_NOT_FOUND', async () => {
    expect(await code(preparePayment(transaction(null), actor, 'sess-1', 'pay-1', input as never, {}))).toBe('PAYMENT_METHOD_NOT_FOUND')
  })
  it('sin clasificar → PAYMENT_KIND_UNKNOWN', async () => {
    expect(await code(preparePayment(transaction({ payId: 'pay-1', name: 'X', financialKind: 'UNKNOWN' }), actor, 'sess-1', 'pay-1', input as never, {}))).toBe('PAYMENT_KIND_UNKNOWN')
  })
  it('reintento con la misma clave e inexistente → IDEMPOTENCY_CONFLICT (la idempotencia se resuelve antes que el medio)', async () => {
    const previous = { id: 'p-1', idempotencyKey: 'payment:T-1' }

    expect(await code(preparePayment(transaction(null, previous), actor, 'sess-1', 'pay-1', input as never, {}))).toBe('IDEMPOTENCY_CONFLICT')
  })
  it('clasificado → continúa', async () => {
    expect(await code(preparePayment(transaction({ payId: 'pay-1', name: 'Transferencia', financialKind: 'BANK_TRANSFER' }), actor, 'sess-1', 'pay-1', input as never, {}))).toBe('OK')
  })
})
