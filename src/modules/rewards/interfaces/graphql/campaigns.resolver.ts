import { GraphQLError } from 'graphql'
import type { GraphQLContext } from '@shared/types/context'

import type { BudgetPeriod, CampaignInput } from '../../application/campaigns'
import {
 createRewardsCampaigns, createRewardsDeliveries, externalDeliveryProviderName
} from '../../infrastructure/campaigns.factory'
import { createCentralRewardsWallet } from '../../infrastructure/central-wallet.factory'
import { authorizedRewardWriter } from './rewards-access'

const operator = (context: GraphQLContext) => authorizedRewardWriter(context, 'platform')

export const campaignResolvers = {
  Query: {
    rewardsCampaignOperations: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const actor = operator(context)
      const campaigns = createRewardsCampaigns(actor.storeId)
      const [budgets, list, grants, deliveries] = await Promise.all([
        campaigns.budgets(), campaigns.campaigns(), campaigns.grants(), createRewardsDeliveries(actor.storeId).list()
      ])

      return { budgets, campaigns: list, grants, deliveries, deliveryProvider: externalDeliveryProviderName() }
    }
  },
  Mutation: {
    createRewardsBudget: (_: unknown, args: { idempotencyKey: string; name: string; capCoins: number; period: BudgetPeriod }, context: GraphQLContext) => {
      const actor = operator(context)

      return createRewardsCampaigns(actor.storeId).createBudget(actor.id, args.idempotencyKey, args.name, args.capCoins, args.period)
    },
    closeRewardsBudget: (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const actor = operator(context)

      return createRewardsCampaigns(actor.storeId).closeBudget(actor.id, args.id)
    },
    createRewardsCampaign: (_: unknown, args: { idempotencyKey: string; input: CampaignInput }, context: GraphQLContext) => {
      const actor = operator(context)

      return createRewardsCampaigns(actor.storeId).createCampaign(actor.id, args.idempotencyKey, { ...args.input, endsAt: args.input.endsAt ?? null })
    },
    activateRewardsCampaign: (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const actor = operator(context)

      return createRewardsCampaigns(actor.storeId).activate(actor.id, args.id)
    },
    pauseRewardsCampaign: (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const actor = operator(context)

      return createRewardsCampaigns(actor.storeId).pause(actor.id, args.id)
    },
    endRewardsCampaign: (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const actor = operator(context)

      return createRewardsCampaigns(actor.storeId).end(actor.id, args.id)
    },
    createRewardsExternalCatalogItem: (_: unknown, args: { idempotencyKey: string; name: string; cost: number; providerSku: string }, context: GraphQLContext) => {
      const actor = operator(context)

      if (!externalDeliveryProviderName()) throw new GraphQLError('No hay un proveedor de entregas configurado', { extensions: { code: 'FAILED_PRECONDITION' } })

      return createCentralRewardsWallet(actor.storeId).createCatalogItem(actor.id, args.idempotencyKey, args.name, args.cost, 'EXTERNAL', args.providerSku)
    },
    retryRewardsDelivery: (_: unknown, args: { redemptionId: string }, context: GraphQLContext) => {
      const actor = operator(context)

      return createRewardsDeliveries(actor.storeId).retry(actor.id, args.redemptionId)
    }
  }
}
