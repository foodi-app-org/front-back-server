import { RewardsProgramService } from '../application/program-service'
import { RewardsProgressService } from '../application/progress'
import { createRewardsRepository } from './sqlite-repository'
import { RewardsFactsSource } from './sync/synced-sales-facts'

export function createRewardsProgress (storeId: string): RewardsProgressService {
  const repository = createRewardsRepository(storeId)
  const program = new RewardsProgramService(repository)

  return new RewardsProgressService(repository, new RewardsFactsSource(storeId, repository), undefined, (tx, cause) => program.recordTransition(tx, cause))
}
