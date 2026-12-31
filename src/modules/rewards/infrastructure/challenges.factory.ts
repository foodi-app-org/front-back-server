import { RewardChallenges } from '../application/challenges'
import { createRewardsRepository } from './sqlite-repository'

export const createRewardChallenges = (storeId: string, actorId: string): RewardChallenges =>
  new RewardChallenges(createRewardsRepository(storeId), actorId)
