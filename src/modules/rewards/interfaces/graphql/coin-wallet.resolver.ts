import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import { hasPermission } from '@shared/infrastructure/authorization/permission-catalog'
import type { GraphQLContext } from '@shared/types/context'

import {
 createCentralRewardsWallet, isCentralRewardsAvailable, isRewardPlatformOperator
} from '../../infrastructure/central-wallet.factory'
import { authorizedRewardWriter } from './rewards-access'

function writeContext (context: GraphQLContext, role: 'owner' | 'platform') {
  const actor = authorizedRewardWriter(context, role)

  return { actorId: actor.id, wallet: createCentralRewardsWallet(actor.storeId) }
}

function readWallet (context: GraphQLContext) {
  return createCentralRewardsWallet(requirePermission(context, 'settings', 'read').idStore)
}

export const coinWalletResolvers = {
  Query: {
    rewardsWalletAccess: (_: unknown, __: unknown, context: GraphQLContext) => {
      const access = requirePermission(context, 'settings', 'read')
      const actor = sessionActor(context)
      const available = isCentralRewardsAvailable()
      const canWrite = available && actor.storeId === access.idStore && hasPermission(access.permissions, 'settings', 'update')
      const isPlatformOperator = actor.storeId === access.idStore && hasPermission(access.permissions, 'settings', 'update') && isRewardPlatformOperator(actor.id)

      return { actorId: actor.id, available, canOperate: available && isPlatformOperator, isPlatformOperator, canRedeem: canWrite && access.isOwner }
    },
    rewardsCoinGrants: (_: unknown, __: unknown, context: GraphQLContext) => writeContext(context, 'platform').wallet.grants(),
    rewardsCoinBalance: (_: unknown, __: unknown, context: GraphQLContext) => readWallet(context).balance(),
    rewardsCoinHistory: (_: unknown, __: unknown, context: GraphQLContext) => readWallet(context).history(),
    rewardsRedemptionCatalog: (_: unknown, __: unknown, context: GraphQLContext) => readWallet(context).catalog(),
    rewardsRedemptions: (_: unknown, __: unknown, context: GraphQLContext) => readWallet(context).redemptions()
  },
  Mutation: {
    requestRewardsCoinGrant: (_: unknown, args: { sourceId: string; amount: number; reason: string }, context: GraphQLContext) => {
      const { wallet, actorId } = writeContext(context, 'platform')

      return wallet.requestGrant(actorId, args.sourceId, args.amount, args.reason)
    },
    approveRewardsCoinGrant: (_: unknown, args: { sourceId: string }, context: GraphQLContext) => {
      const { wallet, actorId } = writeContext(context, 'platform')

      return wallet.approveGrant(actorId, args.sourceId)
    },
    createRewardsCatalogItem: (_: unknown, args: { idempotencyKey: string; name: string; cost: number }, context: GraphQLContext) => {
      const { wallet, actorId } = writeContext(context, 'platform')

      return wallet.createCatalogItem(actorId, args.idempotencyKey, args.name, args.cost)
    },
    deactivateRewardsCatalogItem: async (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const { wallet, actorId } = writeContext(context, 'platform')

      await wallet.deactivateCatalogItem(args.id, actorId)

      return true
    },
    redeemRewardsCatalogItem: (_: unknown, args: { rewardId: string; idempotencyKey: string }, context: GraphQLContext) => {
      const { wallet, actorId } = writeContext(context, 'owner')

      return wallet.redeem(actorId, args.rewardId, args.idempotencyKey)
    },
    resolveRewardsRedemption: (_: unknown, args: { id: string; outcome: 'FULFILLED' | 'CANCELLED'; reference: string }, context: GraphQLContext) => {
      const { wallet, actorId } = writeContext(context, 'platform')

      return wallet.resolve(actorId, args.id, args.outcome, args.reference)
    }
  }
}
