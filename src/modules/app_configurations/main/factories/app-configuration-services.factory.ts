import {
  GetConfigurationUseCase
} from '../../application/use-cases/get-configuration.usecase'

import {
  GetConfigurationsUseCase
} from '../../application/use-cases/get-configurations.usecase'

import {
  GetResolvedConfigurationUseCase
} from '../../application/use-cases/get-resolved-configuration.usecase'

import {
  UpsertConfigurationUseCase
} from '../../application/use-cases/upsert-configuration.usecase'

import {
  UpsertConfigurationsUseCase
} from '../../application/use-cases/upsert-configurations.usecase'

import {
  ResetConfigurationUseCase
} from '../../application/use-cases/reset-configuration.usecase'

import {
  GetConfigurationEventsUseCase
} from '../../application/use-cases/get-configuration-events.usecase'

import {
  SequelizeAppConfigurationRepository
} from '../../infrastructure/repositories/sequelize-app-configuration.repository'

import { readPrimaryActivity } from '@modules/taxes/infrastructure/read-primary-activity'
import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'

const repository = new SequelizeAppConfigurationRepository()

/** CIIU principal del perfil legal: permite activar impuestos sin elegir taxActivity a mano. */
const primaryCiiu = async (storeId: string): Promise<string | null> => (await readPrimaryActivity(storeId))?.code ?? null

/** Indicativo telefónico de Colombia: `countries` no guarda código ISO (cName/cCalCod). */
const COLOMBIA_CALLING_CODE = '57'

/**
 * R4.08 (ONB-1): país ISO-2 de la tienda. Tienda sin país → null (se rechaza activar impuestos);
 * país distinto de Colombia → su nombre (también se rechaza).
 */
const storeCountry = async (storeId: string): Promise<string | null> => {
  const store = await models.Store.schema(MigrationFolder.Public).findOne({ where: { idStore: storeId }, attributes: ['cId'], raw: true }) as { cId?: string | null } | null
  if (!store?.cId) return null
  const country = await models.Countries.schema(MigrationFolder.Public).findOne({ where: { cId: store.cId }, attributes: ['cName', 'cCalCod'], raw: true }) as { cName?: string, cCalCod?: string | null } | null
  if (!country) return null
  return String(country.cCalCod ?? '').replace(/\D/g, '') === COLOMBIA_CALLING_CODE ? 'CO' : (country.cName ?? null)
}

export const AppConfigurationServices = {
  get: new GetConfigurationUseCase(repository),
  getAll: new GetConfigurationsUseCase(repository),
  getResolved: new GetResolvedConfigurationUseCase(repository),
  upsert: new UpsertConfigurationUseCase(repository, primaryCiiu, storeCountry),
  upsertMany: new UpsertConfigurationsUseCase(repository, primaryCiiu, storeCountry),
  reset: new ResetConfigurationUseCase(repository, primaryCiiu, storeCountry),
  getEvents: new GetConfigurationEventsUseCase(repository)
}

/**
 * Compatible with the tenant factory pattern used
 * throughout the existing application.
 *
 * Configurations live in public, but each operation
 * receives its authorized owner from the resolver.
 */
export const AppConfigurationServicesTenantFactory = (
  _tenant: string
) => AppConfigurationServices