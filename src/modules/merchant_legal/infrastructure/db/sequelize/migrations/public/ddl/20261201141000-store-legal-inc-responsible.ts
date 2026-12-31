import { BOOLEAN, QueryInterface } from 'sequelize'

import { STORE_LEGAL_PROFILE_MODEL } from '../../../models/sequelize-store-legal-profile.model'
import { storeLegalProfilesExists } from '../../store-legal-profiles-table'

/**
 * D-11 (RT-03-01): `incResponsible` (responsable de INC) en `store_legal_profiles`. Nullable y SIN
 * backfill: null = sin declarar y `loadTaxProfile` lo deriva (false solo con `taxDefaultCode`
 * NO_GRAVADO explícito), así las tiendas que hoy cobran INC no cambian. El `snapshot` JSON de
 * `store_tax_profile_versions` no necesita DDL. Aditiva e idempotente. Forward-only.
 */
export const up = async (qi: QueryInterface, schemaName: string): Promise<void> => {
  const profiles = { tableName: STORE_LEGAL_PROFILE_MODEL, schema: schemaName }

  // Solo se salta si la tabla no existe: la crea 20261129190100 con las columnas del modelo (ya incluyen esta).
  // Cualquier otro error se propaga: la migración no debe quedar registrada sin la columna.
  if (!await storeLegalProfilesExists(qi, schemaName)) return
  const columns = await qi.describeTable(profiles) as Record<string, unknown>

  if (!('incResponsible' in columns)) {
    await qi.addColumn(profiles, 'incResponsible', { type: BOOLEAN, allowNull: true })
  }
}

export const down = async (): Promise<void> => {
  throw new Error('STORE_LEGAL_INC_RESPONSIBLE_FORWARD_ONLY: el perfil fiscal no se elimina mediante rollback')
}
