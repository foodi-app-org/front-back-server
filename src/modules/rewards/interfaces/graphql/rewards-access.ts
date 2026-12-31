import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import type { GraphQLContext } from '@shared/types/context'
import { GraphQLError } from 'graphql'

import { isRewardPlatformOperator } from '../../infrastructure/central-wallet.factory'

export function authorizedRewardWriter(context: GraphQLContext, role: 'owner' | 'platform') {
  const access = requirePermission(context, 'settings', 'update')
  const actor = sessionActor(context)

  if (actor.storeId !== access.idStore || (role === 'owner' ? !access.isOwner : !isRewardPlatformOperator(actor.id))) {
    throw new GraphQLError('No tienes permiso para esta operación de Rewards', { extensions: { code: 'FORBIDDEN' } })
  }

  return actor
}
