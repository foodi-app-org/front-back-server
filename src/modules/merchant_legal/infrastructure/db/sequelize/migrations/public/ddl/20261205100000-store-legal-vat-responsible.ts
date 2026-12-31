import { BOOLEAN, QueryInterface } from 'sequelize'

import { STORE_LEGAL_PROFILE_MODEL } from '../../../models/sequelize-store-legal-profile.model'
import { storeLegalProfilesExists } from '../../store-legal-profiles-table'

/**
 * C1: `vatResponsible` (responsable de IVA) en `store_legal_profiles`. Nullable y SIN backfill:
 * null = sin declarar y `buildTaxProfile` lo deriva del régimen (solo NO_RESPONSABLE_IVA → false), así
 * ninguna tienda cambia de comportamiento. Permite que un contribuyente del SIMPLE que solo desarrolla
 * actividades del numeral 1 del art. 908 ET se declare no responsable (art. 437 par. 4 ET). El
 * `snapshot` JSON de `store_tax_profile_versions` no necesita DDL. Aditiva e idempotente. Forward-only.
 */
export const up = async (qi: QueryInterface, schemaName: string): Promise<void> => {
  const profiles = { tableName: STORE_LEGAL_PROFILE_MODEL, schema: schemaName }

  // Solo se salta si la tabla no existe: la crea 20261129190100 con las columnas del modelo (ya incluyen esta).
  // Cualquier otro error se propaga: la migración no debe quedar registrada sin la columna.
  if (!await storeLegalProfilesExists(qi, schemaName)) return
  const columns = await qi.describeTable(profiles) as Record<string, unknown>

  if (!('vatResponsible' in columns)) {
    await qi.addColumn(profiles, 'vatResponsible', { type: BOOLEAN, allowNull: true })
  }
}

export const down = async (): Promise<void> => {
  throw new Error('STORE_LEGAL_VAT_RESPONSIBLE_FORWARD_ONLY: el perfil fiscal no se elimina mediante rollback')
}
