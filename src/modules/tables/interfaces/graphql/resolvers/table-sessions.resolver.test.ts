/** @jest-environment node */
import type { GraphQLContext } from '@shared/types/context'

// The resolver module only needs its pure actor helper here: no database or printer.
jest.mock('../../../main/factories/table-sessions.factory', () => ({ TableSessionsFactory: jest.fn() }))
jest.mock('../../../infrastructure/print/table-ticket.printer', () => ({ printTableTicket: jest.fn() }))
jest.mock('@modules/licensing/main/licensing.factory', () => ({ LicensingServices: { license: { assertSale: jest.fn(), gate: jest.fn() } } }))
jest.mock('@shared/infrastructure/authorization/access-resolver', () => ({
  ...jest.requireActual('@shared/infrastructure/authorization/access-resolver'),
  resolveMembership: jest.fn()
}))

import { LicensingError } from '@modules/licensing/domain/license'
import { LicensingServices } from '@modules/licensing/main/licensing.factory'
import { resolveMembership } from '@shared/infrastructure/authorization/access-resolver'

import { TableSessionsFactory } from '../../../main/factories/table-sessions.factory'
import { actorOf, tableSessionsResolvers } from './table-sessions.resolver'

describe('actorOf (alcance de visibilidad de mesas)', () => {
  const context = (access: unknown) => ({ restaurant: 'store-1', User: { id: 'waiter-1' }, access }) as unknown as GraphQLContext

  it('empleado con tables.access sin read_all → OWN', () => {
    expect(actorOf(context({ idStore: 'store-1', isOwner: false, permissions: { tables: ['access', 'read'], orders: ['read_all'] } })))
      .toEqual({ id: 'waiter-1', storeId: 'store-1', scope: 'OWN' })
  })

  it('tables.read_all → ALL; dueño → ALL', () => {
    expect(actorOf(context({ idStore: 'store-1', isOwner: false, permissions: { tables: ['read', 'read_all'] } })).scope).toBe('ALL')
    expect(actorOf(context({ idStore: 'store-1', isOwner: true, permissions: {} })).scope).toBe('ALL')
  })

  it('acceso de otra tienda o ausente → OWN', () => {
    expect(actorOf(context({ idStore: 'store-2', isOwner: true, permissions: {} })).scope).toBe('OWN')
    expect(actorOf(context(undefined)).scope).toBe('OWN')
  })
})

describe('assignTableSession (destinatario válido)', () => {
  const context = { restaurant: 'store-1', User: { id: 'owner-1' }, access: { idStore: 'store-1', isOwner: true, permissions: {} } } as unknown as GraphQLContext
  const assign = jest.fn(async () => ({ session: null, events: [] }))
  const run = (assignee: string) => tableSessionsResolvers.Mutation.assignTableSession({}, { input: { sessionId: 's1', assignee } } as never, context)

  beforeEach(() => {
    jest.mocked(TableSessionsFactory).mockReturnValue({ assign } as never)
    assign.mockClear()
  })

  it('rechaza a un miembro activo cuyo rol no atiende mesas (sin tocar la cuenta)', async () => {
    jest.mocked(resolveMembership).mockResolvedValue({ idStore: 'store-1', userId: 'cook', isOwner: false, eId: 'e1', role: { idRole: 'r', name: 'Cocina' }, permissions: { products: ['read'] } })
    await expect(run('cook')).resolves.toMatchObject({ success: false, code: 'TABLE_SESSION_INVALID_ASSIGNEE' })
    expect(assign).not.toHaveBeenCalled()
  })

  it('rechaza a quien no es miembro activo', async () => {
    jest.mocked(resolveMembership).mockResolvedValue(null)
    await expect(run('ghost')).resolves.toMatchObject({ code: 'TABLE_SESSION_INVALID_ASSIGNEE' })
    expect(assign).not.toHaveBeenCalled()
  })

  it('acepta a un mesero activo (tables.read)', async () => {
    jest.mocked(resolveMembership).mockResolvedValue({ idStore: 'store-1', userId: 'w2', isOwner: false, eId: 'e2', role: { idRole: 'r2', name: 'Mesero' }, permissions: { tables: ['read'] } })
    await run('w2')
    expect(assign).toHaveBeenCalledWith(expect.objectContaining({ assignee: 'w2' }), expect.objectContaining({ id: 'owner-1' }))
  })
})

describe('openTableSession · licencia (abrir una cuenta es una venta nueva)', () => {
  const context = { restaurant: 'store-1', User: { id: 'owner-1' }, access: { idStore: 'store-1', isOwner: true, permissions: {} } } as unknown as GraphQLContext
  const open = jest.fn(async () => null)
  const addItems = jest.fn(async () => null)
  const assertSale = jest.mocked(LicensingServices.license.assertSale)

  beforeEach(() => {
    jest.mocked(TableSessionsFactory).mockReturnValue({ open, addItems } as never)
    open.mockClear(); addItems.mockClear(); assertSale.mockReset()
  })

  it('comercio bloqueado (ENFORCE) → LICENSE_REQUIRED sin abrir la cuenta', async () => {
    assertSale.mockRejectedValue(new LicensingError('LICENSE_REQUIRED', 'Tu suscripción venció'))
    await expect(tableSessionsResolvers.Mutation.openTableSession({}, { input: { tableId: 't1' } } as never, context))
      .resolves.toMatchObject({ success: false, code: 'LICENSE_REQUIRED', message: 'Tu suscripción venció' })
    expect(assertSale).toHaveBeenCalledWith('store-1')
    expect(open).not.toHaveBeenCalled()
  })

  it('agregar a una cuenta abierta: comercio habilitado no lee la cuenta; bloqueado, solo dentro de la gracia', async () => {
    const get = jest.fn(async () => ({ session: { openedAt: '2027-03-01T10:00:00.000Z' } }))

    jest.mocked(TableSessionsFactory).mockReturnValue({ open, addItems, get } as never)
    const gate = jest.mocked(LicensingServices.license.gate)
    const add = () => tableSessionsResolvers.Mutation.addTableSessionItems({}, { input: { sessionId: 's1' } } as never, context)

    gate.mockResolvedValue({ newSale: null, openOrder: () => null, settleOrder: () => null })
    await expect(add()).resolves.toMatchObject({ success: true })
    expect(get).not.toHaveBeenCalled()

    const openOrder = jest.fn((_openedAt: Date) => null as string | null)

    gate.mockResolvedValue({ newSale: 'Tu suscripción venció', openOrder, settleOrder: () => null })
    await expect(add()).resolves.toMatchObject({ success: true })
    expect(openOrder).toHaveBeenCalledWith(new Date('2027-03-01T10:00:00.000Z'))
    expect(addItems).toHaveBeenCalledTimes(2)

    openOrder.mockReturnValue('Tu suscripción venció')
    await expect(add()).resolves.toMatchObject({ success: false, code: 'LICENSE_REQUIRED' })
    expect(addItems).toHaveBeenCalledTimes(2)
    expect(assertSale).not.toHaveBeenCalled()
  })

  it('mover productos entrega al servicio el veredicto de venta nueva (solo una mesa libre lo necesita)', async () => {
    const moveItems = jest.fn(async () => null)

    jest.mocked(TableSessionsFactory).mockReturnValue({ moveItems } as never)
    jest.mocked(LicensingServices.license.gate).mockResolvedValue({ newSale: 'Tu suscripción venció', openOrder: () => null, settleOrder: () => null })
    const input = { sessionId: 's1', itemIds: ['i1'], toTableId: 't2' }

    await expect(tableSessionsResolvers.Mutation.moveTableSessionItems({}, { input } as never, context)).resolves.toMatchObject({ success: true })
    expect(moveItems).toHaveBeenCalledWith(input, expect.objectContaining({ id: 'owner-1' }), 'Tu suscripción venció')
  })
})
