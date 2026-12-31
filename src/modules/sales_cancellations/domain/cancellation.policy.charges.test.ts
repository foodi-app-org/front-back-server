import { roundedCashRefund } from '../../sales_refunds/domain/refund-math'
import {
  assertRetainedChargesAcknowledged, chargeBlockers, describeSaleCharges, projectCancellation, validateCancelablePayment
} from './cancellation.policy'
import type { SaleCancellationSnapshot } from './cancellation.types'

/**
 * Regresión T-60981564 (tenant ba8108df…): datos leídos en solo lectura de la base local el 2026-12-04.
 * Mercancía 36.035,56 + propina 5.000 = 41.035,56 aplicado; efectivo recibido 41.000 (DOWN, unidad 50);
 * asiento: Dr 1105 41.000 · Dr 5395 35,56 · Cr 4135 36.035,56 · Cr 28150501 5.000.
 */
const T60981564: SaleCancellationSnapshot = {
  saleId: '18db2c80-5949-48e9-86f7-a8fe53a752a9',
  saleReference: 'T-60981564',
  historicalState: 4,
  merchandiseNetMinor: '3603556',
  deliveryMinor: '0',
  tipMinor: '500000',
  payments: [{
    id: '351ba1fd-b110-4773-a372-e6a08f120038', kind: 'CASH', direction: 'COLLECTION', status: 'CONFIRMED',
    amountAppliedMinor: '4103556', settlementAmountMinor: '4100000', originalCashVerified: true
  }]
}
const sale = (patch: Partial<SaleCancellationSnapshot>, payment: Partial<SaleCancellationSnapshot['payments'][0]> = {}): SaleCancellationSnapshot =>
  ({ ...T60981564, ...patch, payments: [{ ...T60981564.payments[0], ...payment }] })
const project = (snapshot: SaleCancellationSnapshot) =>
  projectCancellation({ snapshot, refunds: [], accounting: null, proofs: [], settlements: [] })

describe('describeSaleCharges: el desglose no depende de la elegibilidad', () => {
  it('T-60981564 conserva medio, cobro, propina y redondeo', () => {
    expect(describeSaleCharges(T60981564)).toEqual({
      paymentKind: 'CASH', confirmedCollections: 1, pendingCollections: 0,
      appliedMinor: '4103556', settledMinor: '4100000', roundingMinor: '-3556',
      merchandiseMinor: '3603556', tipMinor: '500000', deliveryMinor: '0', unexplainedMinor: '0',
      deliveryMode: null, externalDeliveryMinor: null, thirdPartyDeliveryMinor: null
    })
  })

  it('domicilio externo (pago directo): no entra al cobro, solo se informa; recaudo para un proveedor se distingue del propio', () => {
    const direct = describeSaleCharges(sale({ delivery: { mode: 'THIRD_PARTY_DIRECT', externalChargeMinor: '500000', thirdPartyPayableMinor: '0', merchantCostMinor: null } }))

    expect(direct).toMatchObject({ deliveryMode: 'THIRD_PARTY_DIRECT', externalDeliveryMinor: '500000', thirdPartyDeliveryMinor: '0', deliveryMinor: '0', unexplainedMinor: '0' })
    const collected = describeSaleCharges(sale({ delivery: { mode: 'THIRD_PARTY_COLLECTED', externalChargeMinor: '0', thirdPartyPayableMinor: '500000', merchantCostMinor: null } }))

    expect(collected).toMatchObject({ deliveryMode: 'THIRD_PARTY_COLLECTED', externalDeliveryMinor: '0', thirdPartyDeliveryMinor: '500000' })
  })

  it('con varios cobros suma lo recibido y muestra lo que no se explica', () => {
    const mixed: SaleCancellationSnapshot = { ...T60981564, payments: [T60981564.payments[0], { ...T60981564.payments[0], id: 'p2', kind: 'CARD' }] }
    const charges = describeSaleCharges(mixed)
    const one = BigInt(T60981564.payments[0].amountAppliedMinor)

    expect(charges).toMatchObject({ confirmedCollections: 2, appliedMinor: (one * 2n).toString(), unexplainedMinor: one.toString() })
    expect(charges.tipMinor).toBe('500000')
  })

  it('un importe ilegible queda desconocido (null), no cero', () => {
    expect(describeSaleCharges(sale({ tipMinor: '12.5' })).tipMinor).toBeNull()
    expect(describeSaleCharges(sale({ tipMinor: null })).tipMinor).toBe('0')
  })
})

describe('chargeBlockers: solo diferencias financieras, con importe', () => {
  it('T-60981564: sin diferencia financiera (propina conservada, redondeo DOWN explicado)', () => {
    expect(chargeBlockers(describeSaleCharges(T60981564))).toEqual([])
  })

  it('un cargo sin explicar se reporta con su importe; el domicilio no', () => {
    const charges = describeSaleCharges(sale({ tipMinor: '0', deliveryMinor: '300000' }, { amountAppliedMinor: '3913556', settlementAmountMinor: '3913556' }))

    expect(chargeBlockers(charges)).toEqual([{ code: 'CANCELLATION_UNEXPLAINED_CHARGE', amountMinor: '10000' }])
  })

  it('un redondeo de efectivo hacia arriba (a favor del comercio) también queda explicado', () => {
    const charges = describeSaleCharges(sale({ tipMinor: '0' }, { amountAppliedMinor: '3603556', settlementAmountMinor: '3605000' }))

    expect(charges.roundingMinor).toBe('1444')
    expect(chargeBlockers(charges)).toEqual([])
  })

  it('recibido distinto de lo aplicado sin redondeo de efectivo es una diferencia financiera', () => {
    const charges = describeSaleCharges(sale({ tipMinor: '0' }, { kind: 'CARD', amountAppliedMinor: '3603556', settlementAmountMinor: '3600000' }))

    expect(chargeBlockers(charges)).toEqual([{ code: 'CANCELLATION_SETTLEMENT_MISMATCH', amountMinor: '-3556' }])
  })
})

describe('validateCancelablePayment: propina y domicilio se conservan, las diferencias bloquean', () => {
  it('T-60981564 es cancelable: cobrado 41.000 en efectivo, cargos conservados 5.000', () => {
    expect(validateCancelablePayment(T60981564)).toEqual({ paymentKind: 'CASH', collectedMinor: '4100000', excludedChargesMinor: '500000' })
  })

  it('propina + domicilio suman los cargos conservados', () => {
    const snapshot = sale({ deliveryMinor: '300000' }, { amountAppliedMinor: '4403556', settlementAmountMinor: '4403556' })

    expect(validateCancelablePayment(snapshot).excludedChargesMinor).toBe('800000')
  })

  it('sin cargos mantiene el contrato previo (excluidos = 0)', () => {
    expect(validateCancelablePayment(sale({ tipMinor: '0' }, { amountAppliedMinor: '3603556', settlementAmountMinor: '3600000' })))
      .toEqual({ paymentKind: 'CASH', collectedMinor: '3600000', excludedChargesMinor: '0' })
  })

  it('un cargo sin explicar sigue bloqueando', () => {
    expect(() => validateCancelablePayment(sale({}, { amountAppliedMinor: '4113556', settlementAmountMinor: '4113556' })))
      .toThrow(expect.objectContaining({ code: 'CANCELLATION_CHARGES_REQUIRE_MANUAL_RECONCILIATION' }))
  })

  it('un cobro con tarjeta liquidado por menos de lo aplicado sigue bloqueando', () => {
    expect(() => validateCancelablePayment(sale({}, { kind: 'CARD', settlementAmountMinor: '4100000' })))
      .toThrow(expect.objectContaining({ code: 'CANCELLATION_CHARGES_REQUIRE_MANUAL_RECONCILIATION' }))
  })
})

describe('assertRetainedChargesAcknowledged', () => {
  it('sin cargos no exige confirmación', () => {
    expect(() => assertRetainedChargesAcknowledged('0', undefined)).not.toThrow()
  })
  it.each([[undefined], [null], ['400000'], ['5000']])('rechaza confirmación ausente o distinta (%s)', (ack) => {
    expect(() => assertRetainedChargesAcknowledged('500000', ack))
      .toThrow(expect.objectContaining({ code: 'CANCELLATION_RETAINED_CHARGES_NOT_ACKNOWLEDGED' }))
  })
  it('acepta el importe exacto', () => {
    expect(() => assertRetainedChargesAcknowledged('500000', '500000')).not.toThrow()
  })
})

describe('projectCancellation', () => {
  it('T-60981564 ya no queda en «Cargos por conciliar»: expone medio, cobro y cargos excluidos', () => {
    const view = project(T60981564)

    expect(view.cancellationStatus).not.toBe('CHARGES_REQUIRE_MANUAL_RECONCILIATION')
    expect(view.issues).not.toContain('CANCELLATION_CHARGES_REQUIRE_MANUAL_RECONCILIATION')
    expect(view).toMatchObject({ paymentKind: 'CASH', originalCollectedMinor: '4100000', excludedChargesMinor: '500000', blockers: [] })
    // Sin auditoría contable en este fixture la solicitud sigue cerrada (no se fuerza estado).
    expect(view.canRequest).toBe(false)
  })

  it('una diferencia financiera mantiene el estado y explica el motivo', () => {
    const view = project(sale({}, { amountAppliedMinor: '4113556', settlementAmountMinor: '4113556' }))

    expect(view.cancellationStatus).toBe('CHARGES_REQUIRE_MANUAL_RECONCILIATION')
    expect(view.paymentKind).toBeNull()
    expect(view.charges?.paymentKind).toBe('CASH')
    expect(view.blockers).toEqual([{ code: 'CANCELLATION_UNEXPLAINED_CHARGE', amountMinor: '10000' }])
  })
})

describe('Escenarios de validación T-60981564 (no son autorizaciones de movimiento)', () => {
  it('devolución de toda la mercancía conservando la propina: el motor de devoluciones entrega 36.000 en efectivo', () => {
    const net = 3603556n
    const applied = 4103556n
    const settled = 4100000n
    // physicalNet de manage-sale-refunds: mercancía menos el redondeo absorbido.
    const physical = net - (applied - settled)

    expect(roundedCashRefund({ netMinor: net, physicalNetMinor: physical, unitMinor: 5000n, refundedBeforeMinor: 0n, amountMinor: net })).toBe(3600000n)
  })

  it('la propina (5.000) no forma parte de lo devuelto: recibido 41.000 − efectivo devuelto 36.000 = propina', () => {
    const charges = describeSaleCharges(T60981564)

    expect(BigInt(charges.settledMinor ?? '0') - 3600000n).toBe(BigInt(charges.tipMinor ?? '0'))
  })
})
