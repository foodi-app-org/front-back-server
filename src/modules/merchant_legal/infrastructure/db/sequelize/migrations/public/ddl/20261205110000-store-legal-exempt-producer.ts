import { BOOLEAN, QueryInterface } from 'sequelize'

import { STORE_LEGAL_PROFILE_MODEL } from '../../../models/sequelize-store-legal-profile.model'
import { storeLegalProfilesExists } from '../../store-legal-profiles-table'

/**
 * C3: `exemptProducer` (productor de bienes exentos, art. 477 ET) en `store_legal_profiles`. Nullable y SIN backfill:
 * null = sin declarar y se conserva el comportamiento previo (se permite `IVA_EXENTO`), así
 * ninguna tienda cambia de comportamiento. false = minorista: sus productos exentos se venden como
 * excluidos (art. 439 ET: el comercializador no es responsable por bienes exentos). El
 * `snapshot` JSON de `store_tax_profile_versions` no necesita DDL. Aditiva e idempotente. Forward-only.
 */
export const up = async (qi: QueryInterface, schemaName: string): Promise<void> => {
  const profiles = { tableName: STORE_LEGAL_PROFILE_MODEL, schema: schemaName }

  // Solo se salta si la tabla no existe: la crea 20261129190100 con las columnas del modelo (ya incluyen esta).
  // Cualquier otro error se propaga: la migración no debe quedar registrada sin la columna.
  if (!await storeLegalProfilesExists(qi, schemaName)) return
  const columns = await qi.describeTable(profiles) as Record<string, unknown>

  if (!('exemptProducer' in columns)) {
    await qi.addColumn(profiles, 'exemptProducer', { type: BOOLEAN, allowNull: true })
  }
}

export const down = async (): Promise<void> => {
  throw new Error('STORE_LEGAL_EXEMPT_PRODUCER_FORWARD_ONLY: el perfil fiscal no se elimina mediante rollback')
}
