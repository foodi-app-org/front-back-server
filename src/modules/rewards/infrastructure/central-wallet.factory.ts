import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'

import { RewardsCoinWallet } from '../application/coin-wallet'
import { createRewardsRepository } from './sqlite-repository'

export function rewardsCentralEnabled (env: NodeJS.ProcessEnv, dialect: string): boolean {
  return env.REWARDS_CENTRAL_AUTHORITY === '1' && env.POS_ORCHESTRATED !== '1' && dialect === 'sqlite'
}

export function isRewardPlatformOperator (actorId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!actorId) return false

  return (env.REWARDS_PLATFORM_OPERATOR_IDS ?? '').split(',').some(id => id.trim() === actorId)
}

export function isCentralRewardsAvailable (): boolean {
  if (process.env.REWARDS_CENTRAL_AUTHORITY !== '1' || process.env.POS_ORCHESTRATED === '1') return false

  return rewardsCentralEnabled(process.env, connect().getDialect())
}

export function createCentralRewardsWallet (storeId: string): RewardsCoinWallet {
  if (!isCentralRewardsAvailable()) throw new Error('REWARDS_CENTRAL_UNAVAILABLE')

  return new RewardsCoinWallet(createRewardsRepository(storeId))
}
