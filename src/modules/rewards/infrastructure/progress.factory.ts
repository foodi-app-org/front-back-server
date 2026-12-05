import { createRewardsRepository } from './sqlite-repository'
import { RewardsFactsSource } from './sync/synced-sales-facts'
import { RewardsProgressService } from '../application/progress'
import { RewardsProgramService } from '../application/program-service'

export function createRewardsProgress (storeId: string): RewardsProgressService {
  const repository = createRewardsRepository(storeId)
  const program = new RewardsProgramService(repository)
  return new RewardsProgressService(repository, new RewardsFactsSource(storeId, repository), undefined, (tx, cause) => program.recordTransition(tx, cause))
}
