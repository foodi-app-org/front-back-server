import { RewardsCampaigns } from '../application/campaigns'
import { RewardsDeliveries } from '../application/deliveries'
import { isCentralRewardsAvailable } from './central-wallet.factory'
import { deliveryProviderFromEnv } from './delivery/http-provider'
import { createRewardsRepository } from './sqlite-repository'

/** Campaigns, budgets and deliveries live only on the central authority. */
export function createRewardsCampaigns(storeId: string): RewardsCampaigns {
  if (!isCentralRewardsAvailable()) throw new Error('REWARDS_CENTRAL_UNAVAILABLE')

  return new RewardsCampaigns(createRewardsRepository(storeId))
}

export function createRewardsDeliveries(storeId: string): RewardsDeliveries {
  if (!isCentralRewardsAvailable()) throw new Error('REWARDS_CENTRAL_UNAVAILABLE')

  return new RewardsDeliveries(createRewardsRepository(storeId), deliveryProviderFromEnv())
}

export const externalDeliveryProviderName = (): string | null => deliveryProviderFromEnv()?.name ?? null
