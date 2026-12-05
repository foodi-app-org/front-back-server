import { SequelizeSalesFactsRepository } from '../../sales/infrastructure/repositories/sequelize-sales-facts.repository'
import { createRewardsRepository } from './sqlite-repository'
import { EvaluateSalesChallenge } from '../application/evaluate-sales-challenge'

/** The caller must derive storeId from an authorized server-side context. */
export function createSalesChallengeEvaluator(storeId: string): EvaluateSalesChallenge {
  if (typeof storeId !== 'string' || !storeId.trim()) throw new Error('REWARDS_STORE_REQUIRED')
  return new EvaluateSalesChallenge(new SequelizeSalesFactsRepository(storeId, createRewardsRepository(storeId)))
}
