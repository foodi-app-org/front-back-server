import { EconomicActivity } from '../entities/economic-activity.entity'
import {
 StoreFiscalChangeResult, StoreFiscalSnapshot, StoreLegalProfile, StoreLegalProfileView, StoreTaxProfileVersion
} from '../entities/store-legal-profile.entity'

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

  /**
   * R4.02/R4.04: registra una versión del perfil fiscal (append-only) y, si ya rige
   * (`effectiveFrom <= now`), actualiza el perfil vigente en la misma transacción.
   * Un cambio inmediato reemplaza las versiones programadas pendientes (H5).
   * Lanza si la tienda no tiene perfil legal.
   */
  applyFiscalChange(
    idStore: string,
    snapshot: StoreFiscalSnapshot,
    meta: { effectiveFrom: Date, actorId: string, reason: string },
    now: Date,
    /** Versión vigente esperada (undefined = sin verificación). Se compara bajo el bloqueo de fila. */
    expectedVersionId?: string | null
  ): Promise<StoreFiscalChangeResult>
  /**
   * Perfil fiscal de la tienda para su propietario: identidad, estado vigente en `now` y las `limit`
   * versiones más recientes con su estado. null si la tienda no tiene perfil legal.
   */
  findFiscalView(idStore: string, now: Date, limit: number): Promise<StoreLegalProfileView | null>
  /** H5: cancela una versión programada pendiente (`effectiveFrom > now`) de la tienda. Lanza si no existe. */
  cancelScheduledVersion(idStore: string, stpvId: string, now: Date): Promise<StoreTaxProfileVersion>
}
