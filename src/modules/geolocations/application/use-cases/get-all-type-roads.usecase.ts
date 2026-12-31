import { TypeRoad } from '@modules/geolocations/domain/entities/type-road.entity'
import { TypeRoadRepository } from '@modules/geolocations/domain/repositories/type-road.repository'

/**
 * Retrieves all active road types.
 */
export class GetAllTypeRoadsUseCase {
  constructor(private readonly typeRoadRepository: TypeRoadRepository) { }

  async execute(): Promise<{ success: boolean, message: string, data: TypeRoad[] }> {
    const data = await this.typeRoadRepository.getAllActive()

    return { success: true, message: 'Type roads retrieved successfully', data }
  }
}
