import {
 BOOLEAN, QueryInterface, STRING
} from 'sequelize'

import { STORE_LEGAL_PROFILE_MODEL } from '../../../models/sequelize-store-legal-profile.model'
import {
  columnsStoreTaxProfileVersion,
  STORE_TAX_PROFILE_VERSION_MODEL
} from '../../../models/sequelize-store-tax-profile-version.model'

/**
 * R4.04/R4.06/R4.13: `isFranchise` y `tradeName` en `store_legal_profiles` y la tabla
 * `store_tax_profile_versions` (perfil fiscal con vigencia, actor y motivo).
 * Aditiva e idempotente: solo crea lo que falta. Forward-only: el historial fiscal no se borra.
 */
export const STORE_TAX_PROFILE_VERSIONS_INDEX = 'stpv_store_effective_from'

const describe = async (qi: QueryInterface, table: { tableName: string, schema: string }): Promise<Record<string, unknown> | null> => {
  try {
    return await qi.describeTable(table) as Record<string, unknown>
  } catch {
    return null
  }
}

export const up = async (qi: QueryInterface, schemaName: string): Promise<void> => {
  const profiles = { tableName: STORE_LEGAL_PROFILE_MODEL, schema: schemaName }
  const columns = await describe(qi, profiles)

  if (columns && !('isFranchise' in columns)) {
    await qi.addColumn(profiles, 'isFranchise', { type: BOOLEAN, allowNull: false, defaultValue: false })
  }
  if (columns && !('tradeName' in columns)) {
    await qi.addColumn(profiles, 'tradeName', { type: STRING(150), allowNull: true })
  }

  const versions = { tableName: STORE_TAX_PROFILE_VERSION_MODEL, schema: schemaName }

  if (!(await describe(qi, versions))) {
    await qi.createTable(versions, columnsStoreTaxProfileVersion)
  }
  // Repara una ejecución caída entre createTable y addIndex.
  const indexes = await qi.showIndex(versions) as Array<{ name?: string }>

  if (!indexes.some(index => index?.name === STORE_TAX_PROFILE_VERSIONS_INDEX)) {
    await qi.addIndex(versions, ['idStore', 'effectiveFrom'], { name: STORE_TAX_PROFILE_VERSIONS_INDEX })
  }
}

export const down = async (): Promise<void> => {
  throw new Error('STORE_TAX_PROFILE_VERSIONS_FORWARD_ONLY: el historial fiscal no se elimina mediante rollback')
}
