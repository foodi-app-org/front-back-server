/** @jest-environment node */
import {
 createTabLookupMemo, redactTableEvent, visibleTableEvent
} from './table-activity'

describe('redactTableEvent (política de visibilidad en tiempo real)', () => {
  const event = {
    eventId: 'e-1', eventType: 'TABLE_ORDER_ADDED' as const, storeId: 's-1', tableId: 't-1', sessionId: 'ses-1',
    saleId: 'sale-1', version: 3, occurredAt: '2026-11-30T00:00:00.000Z', actorId: 'waiter-2'
  }
  const bare = { ...event, sessionId: null, saleId: null, actorId: null }

  it('ALL recibe el evento completo', () => {
    expect(redactTableEvent(event, { scope: 'ALL', userId: 'waiter-1', handles: false })).toEqual(event)
  })

  it('OWN: cuenta de otro empleado → solo invalidación (sin sesión, venta ni actor)', () => {
    expect(redactTableEvent(event, { scope: 'OWN', userId: 'waiter-1', handles: false })).toEqual(bare)
  })

  it('OWN: su propia acción o una cuenta que atiende → completo', () => {
    expect(redactTableEvent(event, { scope: 'OWN', userId: 'waiter-2', handles: false })).toEqual(event)
    expect(redactTableEvent(event, { scope: 'OWN', userId: 'waiter-1', handles: true })).toEqual(event)
  })

  it('READY nunca se redacta', () => {
    const ready = { ...event, eventType: 'READY' as const, sessionId: null, saleId: null, actorId: 'system' }

    expect(redactTableEvent(ready, { scope: 'OWN', userId: 'waiter-1', handles: false })).toEqual(ready)
  })
})

describe('consulta de la cuenta por evento (memo) y fail-closed', () => {
  const event = {
    eventId: 'e-9', eventType: 'TABLE_ORDER_ADDED' as const, storeId: 's-1', tableId: 't-1', sessionId: 'ses-1',
    saleId: null, version: 2, occurredAt: '2026-11-30T00:00:00.000Z', actorId: 'waiter-2'
  }

  it('dos suscriptores del mismo evento: una sola lectura; otro evento o TTL vencido vuelve a leer', async () => {
    let clock = 0
    const load = jest.fn(async () => ({ assignedTo: 'waiter-1', openedBy: 'waiter-2' }))
    const find = createTabLookupMemo(load, { ttlMs: 10_000, now: () => clock })

    await Promise.all([find('s-1', 'e-9', 'ses-1'), find('s-1', 'e-9', 'ses-1')])
    expect(load).toHaveBeenCalledTimes(1)
    await find('s-1', 'e-10', 'ses-1')
    expect(load).toHaveBeenCalledTimes(2)
    clock = 10_000
    await find('s-1', 'e-9', 'ses-1')
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('tamaño acotado: expulsa la entrada más antigua', async () => {
    const load = jest.fn(async () => null)
    const find = createTabLookupMemo(load, { max: 2, now: () => 0 })

    await find('s-1', 'a', 'x'); await find('s-1', 'b', 'x'); await find('s-1', 'c', 'x')
    await find('s-1', 'a', 'x')
    expect(load).toHaveBeenCalledTimes(4)
  })

  it('un fallo de lectura no se memoiza y el evento sale redactado sin cerrar el stream', async () => {
    const load = jest.fn().mockRejectedValueOnce(new Error('db down')).mockResolvedValue({ assignedTo: 'waiter-1', openedBy: 'waiter-2' })
    const find = createTabLookupMemo(load)
    const viewer = { scope: 'OWN' as const, userId: 'waiter-1' }

    await expect(visibleTableEvent(event, viewer, async id => await find('s-1', event.eventId, id)))
      .resolves.toEqual({ ...event, sessionId: null, saleId: null, actorId: null })
    expect(await visibleTableEvent(event, viewer, async id => await find('s-1', event.eventId, id))).toEqual(event)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('ALL o evento propio no consultan la cuenta', async () => {
    const findTab = jest.fn(async () => null)

    expect(await visibleTableEvent(event, { scope: 'ALL', userId: 'waiter-1' }, findTab)).toEqual(event)
    expect(await visibleTableEvent(event, { scope: 'OWN', userId: 'waiter-2' }, findTab)).toEqual(event)
    expect(findTab).not.toHaveBeenCalled()
  })
})
