import { EconomicActivity } from '../../domain/entities/economic-activity.entity'
import { EconomicActivityRepository } from '../../domain/repositories/merchant-legal.repository'

/**
 * Lista las actividades económicas (CIIU) activas, opcionalmente filtradas.
 */
export class GetEconomicActivitiesUseCase {
  constructor(private readonly repository: EconomicActivityRepository) { }

  async execute(search?: string | null): Promise<EconomicActivity[]> {
    return this.repository.getAllActive(search)
  }
}
