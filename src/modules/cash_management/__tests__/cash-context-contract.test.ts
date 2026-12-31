/** @jest-environment node */
import type { GraphQLContext } from '@shared/types/context'

import { cashManagementResolvers } from '../interfaces/graphql/resolvers/cash.resolver'

const context = (finance: string[]): GraphQLContext => ({
  restaurant: 'cash-contract',
  User: { id: 'operator-1' },
  access: { idStore: 'cash-contract', isOwner: false, permissions: { finance } }
} as unknown as GraphQLContext)

describe('cashManagementContext contract', () => {
  it('reports the effective movement permission as canSpend', async () => {
    const granted = await cashManagementResolvers.Query.cashManagementContext(null, null, context(['create']))
    expect(granted).toMatchObject({ canMove: true, canSpend: true })

    const denied = await cashManagementResolvers.Query.cashManagementContext(null, null, context(['read']))
    expect(denied).toMatchObject({ canMove: false, canSpend: false })
  })
})
