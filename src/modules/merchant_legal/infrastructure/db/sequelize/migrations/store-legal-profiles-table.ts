import { QueryInterface, QueryTypes } from 'sequelize'

import { STORE_LEGAL_PROFILE_MODEL } from '../models/sequelize-store-legal-profile.model'

/**
 * ¿Existe `store_legal_profiles` en el esquema? Consulta explícita al catálogo: un error (bloqueo, conexión,
 * permisos) se propaga y la migración NO queda registrada; solo «la tabla no existe» permite saltarla.
 */
export async function storeLegalProfilesExists (qi: QueryInterface, schema: string): Promise<boolean> {
  if (qi.sequelize.getDialect() === 'sqlite') {
    const rows = await qi.sequelize.query<{ name: string }>('SELECT name FROM sqlite_master WHERE type=\'table\' AND name=:name',
      { replacements: { name: `${schema}.${STORE_LEGAL_PROFILE_MODEL}` }, type: QueryTypes.SELECT })

    return rows.length > 0
  }
  const rows = await qi.sequelize.query<{ n: string }>('SELECT 1 AS n FROM information_schema.tables WHERE table_schema=:schema AND table_name=:table',
    { replacements: { schema, table: STORE_LEGAL_PROFILE_MODEL }, type: QueryTypes.SELECT })

  return rows.length > 0
}
