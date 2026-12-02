import { verifyRefundSettlement, type RefundSettlementSource } from './refund-settlement-ledger'

const row = (patch: Partial<RefundSettlementSource> = {}): RefundSettlementSource => ({
  refundId: 'r1', saleId: 's1', saleReference: 'T-1', status: 'COMPLETED', requestedAt: '2026-11-30T10:00:00Z', confirmedAt: '2026-11-30T10:00:00Z',
  amountMinor: '1002000', paymentId: 'p-ref', originalPaymentId: 'p-col', originalPaymentKind: 'CASH', originalPaymentDirection: 'COLLECTION',
  originalPaymentStatus: 'CONFIRMED', paymentDirection: 'REFUND', paymentStatus: 'CONFIRMED', paymentAmountMinor: '1002000',
  paymentSettlementMinor: '1000000', paymentRoundingMinor: '-2000', cashTenderedMinor: '1000000', cashChangeMinor: '0',
  paymentOriginalId: 'p-col', paymentSaleId: 's1', paymentKind: 'CASH', paymentSessionId: 'cs', paymentStoreId: 'st', originalPaymentStoreId: 'st',
  movementId: 'm1', movementDirection: 'OUT', movementType: 'REFUND_CASH', movementAmountMinor: '1000000', movementSessionId: 'cs', movementStoreId: 'st',
  ...patch
})

describe('ledger de devoluciones con redondeo de efectivo', () => {
  it('importe comercial ≠ efectivo entregado: el movimiento debe ser el efectivo entregado', () => {
    expect(verifyRefundSettlement([row()], 'st')[0].issues).toEqual([])
    expect(verifyRefundSettlement([row({ movementAmountMinor: '1002000' })], 'st')[0].issues).toContain('REFUND_CASH_MOVEMENT_MISMATCH')
  })

  it('paso sin efectivo (settled 0): sin movimiento es correcto y con movimiento es error', () => {
    const zero = { amountMinor: '3000', paymentAmountMinor: '3000', paymentSettlementMinor: '0', paymentRoundingMinor: '-3000', cashTenderedMinor: '0' }
    expect(verifyRefundSettlement([row({ ...zero, movementId: null, movementDirection: null, movementType: null, movementAmountMinor: null, movementSessionId: null, movementStoreId: null })], 'st')[0].issues).toEqual([])
    expect(verifyRefundSettlement([row({ ...zero, movementAmountMinor: '0' })], 'st')[0].issues).toContain('REFUND_CASH_ZERO_MOVEMENT')
  })
})
