import { findActorStanding } from '@modules/payments/interfaces/graphql/resolvers/payment-actor.resolver'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'

import { orderBoardHistoryResolvers } from './order-board-history.resolver'

jest.mock('@modules/payments/interfaces/graphql/resolvers/payment-actor.resolver', () => ({ findActorStanding: jest.fn() }))
jest.mock('@shared/infrastructure/authorization/authorize', () => ({ requirePermission: jest.fn() }))

const standing = { isOwner: true, employment: 'SUSPENDED', employeeId: 'emp-1' }
const context = { restaurant: 'store-1' } as never
const item = { idStore: 'store-1', movedBy: 'user-1' }

describe('OrderBoardHistoryItem.actor', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    ;(findActorStanding as jest.Mock).mockResolvedValue(standing)
    ;(requirePermission as jest.Mock).mockReturnValue({ idStore: 'store-1' })
  })

  it('expone rol, estado y perfil con employees.read', async () => {
    await expect(orderBoardHistoryResolvers.actor(item, {}, context)).resolves.toEqual(standing)
  })

  it('oculta el perfil sin employees.read pero conserva rol y estado', async () => {
    ;(requirePermission as jest.Mock).mockImplementation((_c, resource: string) => {
      if (resource === 'employees') throw new Error('forbidden')

      return { idStore: 'store-1' }
    })
    await expect(orderBoardHistoryResolvers.actor(item, {}, context)).resolves.toEqual({ ...standing, employeeId: null })
  })

  it('no resuelve datos de otro comercio ni sin orders.read', async () => {
    await expect(orderBoardHistoryResolvers.actor({ ...item, idStore: 'other' }, {}, context)).resolves.toBeNull()
    ;(requirePermission as jest.Mock).mockImplementation(() => { throw new Error('forbidden') })
    await expect(orderBoardHistoryResolvers.actor(item, {}, context)).resolves.toBeNull()
    expect(findActorStanding).not.toHaveBeenCalled()
  })
})
