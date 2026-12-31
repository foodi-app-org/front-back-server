import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import type { GraphQLContext } from '@shared/types/context'
import { GraphQLError } from 'graphql'

import { RewardsLevels } from '../../application/levels'
import type { RewardLevel } from '../../domain/levels'
import { isCentralRewardsAvailable } from '../../infrastructure/central-wallet.factory'
import { createRewardsRepository } from '../../infrastructure/sqlite-repository'
import { authorizedRewardWriter } from './rewards-access'

function centralLevels(storeId: string): RewardsLevels {
  if (!isCentralRewardsAvailable()) {
    throw new GraphQLError('La instancia central de Rewards no está disponible', { extensions: { code: 'REWARDS_CENTRAL_UNAVAILABLE' } })
  }

  return new RewardsLevels(createRewardsRepository(storeId))
}

export const levelResolvers = {
  Query: {
    rewardsMerchantLevel: (_: unknown, __: unknown, context: GraphQLContext) =>
      centralLevels(requirePermission(context, 'settings', 'read').idStore).current()
  },
  Mutation: {
    publishRewardsLevels: (_: unknown, args: { levels: RewardLevel[]; expectedVersion: number; idempotencyKey: string }, context: GraphQLContext) => {
      const actor = authorizedRewardWriter(context, 'platform')

      return centralLevels(actor.storeId).publish(args.levels, args.expectedVersion, args.idempotencyKey, actor.id)
    }
  }
}
