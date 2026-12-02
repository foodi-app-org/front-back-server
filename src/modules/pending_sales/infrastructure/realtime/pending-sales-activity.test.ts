/** @jest-environment node */
import { redactPendingSalesEvent } from './pending-sales-activity'

describe('redactPendingSalesEvent (política de visibilidad en tiempo real)', () => {
  const event = {
    eventId: 'e-1', eventType: 'SAVED' as const, storeId: 's-1', pendingSaleId: 'ps-1', ticket: 'T-7', actorId: 'waiter-2', occurredAt: '2026-11-30T00:00:00.000Z'
  }

  it('ALL recibe el evento completo', () => {
    expect(redactPendingSalesEvent(event, 'ALL', 'waiter-1')).toEqual(event)
  })

  it('OWN: su propia acción → completo', () => {
    expect(redactPendingSalesEvent(event, 'OWN', 'waiter-2')).toEqual(event)
  })

  it('OWN: orden de otro empleado → solo invalidación (sin id, ticket ni actor)', () => {
    expect(redactPendingSalesEvent(event, 'OWN', 'waiter-1')).toEqual({ ...event, pendingSaleId: null, ticket: null, actorId: null })
  })
})
