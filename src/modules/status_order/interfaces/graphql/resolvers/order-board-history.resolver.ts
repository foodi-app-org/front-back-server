import { findActorStanding } from '@modules/payments/interfaces/graphql/resolvers/payment-actor.resolver'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import type { GraphQLContext } from '@shared/types/context'

interface HistoryItemParent {
  idStore?: string | null
  movedBy?: string | null
}

export const orderBoardHistoryResolvers = {
  /** Same tenant and permission rules as the history query; the profile id also needs employees.read. */
  async actor (parent: HistoryItemParent, _args: unknown, context: GraphQLContext) {
    const { idStore, movedBy } = parent

    if (!idStore || !movedBy || idStore !== context.restaurant) return null
    try {
      requirePermission(context, 'orders', 'read')
    } catch {
      return null
    }
    const standing = await findActorStanding(idStore, movedBy, context)

    if (!standing) return null
    let canOpenProfile = false

    try {
      canOpenProfile = requirePermission(context, 'employees', 'read').idStore === idStore
    } catch {
      // Without employees.read the role stays visible but the profile does not.
    }

    return { ...standing, employeeId: canOpenProfile ? standing.employeeId : null }
  }
}
