import { TypeRoad } from '../entities/type-road.entity'

/**
 * Repository contract for road types.
 */
export interface TypeRoadRepository {
  getAllActive(): Promise<TypeRoad[]>
}
