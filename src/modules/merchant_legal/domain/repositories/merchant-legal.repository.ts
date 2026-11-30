import { EconomicActivity } from '../entities/economic-activity.entity'
import { StoreLegalProfile } from '../entities/store-legal-profile.entity'

export interface EconomicActivityRepository {
  /** Actividades activas; filtra por código o nombre si se pasa `search`. */
  getAllActive(search?: string | null): Promise<EconomicActivity[]>
  findActiveByCodes(codes: string[]): Promise<EconomicActivity[]>
}

export interface StoreLegalProfileRepository {
  /**
   * Crea/actualiza el perfil legal y reemplaza las actividades del comercio
   * en una sola transacción.
   */
  save(
    profile: Omit<StoreLegalProfile, 'slpId' | 'createdAt' | 'updatedAt'>,
    activities: Array<{ eaId: string, isPrimary: boolean }>
  ): Promise<StoreLegalProfile>
}
