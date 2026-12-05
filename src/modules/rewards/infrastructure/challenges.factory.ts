import { createRewardsRepository } from './sqlite-repository'
import { RewardChallenges } from '../application/challenges'

export const createRewardChallenges = (storeId: string, actorId: string): RewardChallenges =>
  new RewardChallenges(createRewardsRepository(storeId), actorId)
