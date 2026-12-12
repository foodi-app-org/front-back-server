import { createHash } from 'node:crypto'
import type { QueryInterface } from 'sequelize'

import { thirdPartyColumns, thirdPartyTaxProfileColumns } from './models/sequelize-third-party.model'

/**
 * DDL del maestro de terceros y su perfil tributario versionado (roadmap 07 F2). Tablas nuevas, por tenant.
 * La migración `migrations/ddl/20261209100000-create-third-parties.ts` solo delega aquí (pendiente de crear
 * con el backend detenido: ver «Proveedores - Estado del módulo» en el vault).
 */
export async function createThirdPartiesTables (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const parties = { tableName: 'third_parties', schema: schemaName }
  const profiles = { tableName: 'third_party_tax_profiles', schema: schemaName }
  const ix = 'tp_' + createHash('sha256').update(schemaName).digest('hex').slice(0, 12)
  await qi.sequelize.transaction(async transaction => {
    await qi.createTable(parties, thirdPartyColumns, { transaction })
    // Un documento identifica a un solo tercero del comercio.
    await qi.addIndex(parties, ['idStore', 'docType', 'docNumber'], { unique: true, name: `${ix}_document`, transaction })
    await qi.addIndex(parties, ['idStore', 'status', 'name'], { name: `${ix}_name`, transaction })
    await qi.createTable(profiles, thirdPartyTaxProfileColumns, { transaction })
    // Una sola versión por fecha de inicio; la vigente se busca por (tercero, validFrom).
    await qi.addIndex(profiles, ['thirdPartyId', 'validFrom'], { unique: true, name: `${ix}_profile`, transaction })
  })
}

export async function dropThirdPartiesTables (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  await qi.dropTable({ tableName: 'third_party_tax_profiles', schema: schemaName })
  await qi.dropTable({ tableName: 'third_parties', schema: schemaName })
}
