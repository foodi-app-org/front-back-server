import {
 DataTypes, QueryInterface, STRING
} from 'sequelize'

import { STORE_TAX_PROFILE_VERSION_MODEL } from '../../../models/sequelize-store-tax-profile-version.model'

/**
 * H5: `supersededAt`/`supersededBy` en `store_tax_profile_versions`. Una versión programada queda
 * reemplazada cuando un cambio inmediato posterior la anula, o cancelada por el propietario
 * (`supersededBy` null); en ambos casos no rige. Aditiva e idempotente. Forward-only.
 */
export const up = async (qi: QueryInterface, schemaName: string): Promise<void> => {
  const versions = { tableName: STORE_TAX_PROFILE_VERSION_MODEL, schema: schemaName }
  let columns: Record<string, unknown>

  try {
    columns = await qi.describeTable(versions) as Record<string, unknown>
  } catch {
    return // La tabla la crea 20261201130000 con las columnas del modelo (ya incluyen estas).
  }
  if (!('supersededAt' in columns)) {
    await qi.addColumn(versions, 'supersededAt', { type: DataTypes.DATE, allowNull: true })
  }
  if (!('supersededBy' in columns)) {
    await qi.addColumn(versions, 'supersededBy', { type: STRING(36), allowNull: true })
  }
}

export const down = async (): Promise<void> => {
  throw new Error('STORE_TAX_PROFILE_VERSIONS_SUPERSEDED_FORWARD_ONLY: el historial fiscal no se elimina mediante rollback')
}
