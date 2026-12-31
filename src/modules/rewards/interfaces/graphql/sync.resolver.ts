import type { GraphQLContext } from '@shared/types/context'
import { GraphQLError } from 'graphql'

import { RewardsSyncInbox } from '../../application/sync-inbox'
import { isCentralRewardsAvailable } from '../../infrastructure/central-wallet.factory'
import { createRewardsRepository } from '../../infrastructure/sqlite-repository'
import { authorizedRewardWriter } from './rewards-access'

/** Installation credentials are issued by a platform operator for the active store only. */
function operatorInbox(context: GraphQLContext): { inbox: RewardsSyncInbox; actorId: string } {
  const actor = authorizedRewardWriter(context, 'platform')

  if (!isCentralRewardsAvailable()) {
    throw new GraphQLError('La instancia central de Rewards no está disponible', { extensions: { code: 'REWARDS_CENTRAL_UNAVAILABLE' } })
  }

  return { inbox: new RewardsSyncInbox(createRewardsRepository(actor.storeId)), actorId: actor.id }
}

export const syncResolvers = {
  Query: {
    rewardsSyncInstallations: (_: unknown, __: unknown, context: GraphQLContext) => operatorInbox(context).inbox.installations()
  },
  Mutation: {
    registerRewardsSyncInstallation: (_: unknown, args: { label: string }, context: GraphQLContext) => {
      const { inbox, actorId } = operatorInbox(context)

      return inbox.register(actorId, args.label)
    },
    revokeRewardsSyncInstallation: (_: unknown, args: { installationId: string }, context: GraphQLContext) => {
      const { inbox, actorId } = operatorInbox(context)

      return inbox.revoke(actorId, args.installationId)
    }
  }
}
