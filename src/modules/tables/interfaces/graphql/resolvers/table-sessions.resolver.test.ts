/** @jest-environment node */
import type { GraphQLContext } from '@shared/types/context'

// The resolver module only needs its pure actor helper here: no database or printer.
jest.mock('../../../main/factories/table-sessions.factory', () => ({ TableSessionsFactory: jest.fn() }))
jest.mock('../../../infrastructure/print/table-ticket.printer', () => ({ printTableTicket: jest.fn() }))
jest.mock('@shared/infrastructure/authorization/access-resolver', () => ({
  ...jest.requireActual('@shared/infrastructure/authorization/access-resolver'),
  resolveMembership: jest.fn()
}))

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
