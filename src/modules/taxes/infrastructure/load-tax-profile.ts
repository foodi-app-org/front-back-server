import { Op } from 'sequelize'
import { ConfigurationScope } from '@modules/app_configurations/domain/entities/app-configuration.entity'
import { AppConfigurationServices } from '@modules/app_configurations/main/factories/app-configuration-services.factory'
import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'

import {
 buildTaxProfile, PrimaryEconomicActivity, TaxProfile
} from '../domain/tax-profile'
import { readPrimaryActivity } from './read-primary-activity'

/** Componente de configuración de la tienda (app_configurations/domain/configuration-schema.ts). */
const STORE_SETTINGS_COMPONENT = 'StoreSettings'

export interface LegalFiscalData {
  taxRegime: unknown
  isFranchise?: unknown
  /** D-11: responsable de INC (null/ausente = sin declarar). */
  incResponsible?: unknown
  /** C1: responsable de IVA (null/ausente = sin declarar: se deriva del régimen). */
  vatResponsible?: unknown
  /** C3: productor de bienes exentos (null/ausente = sin declarar). */
  exemptProducer?: unknown
}

export interface TaxProfileSources {
  readSettings: (storeId: string) => Promise<Record<string, unknown>>
  /** Datos fiscales del perfil legal vigentes en `at` (R4.04: versión programada o perfil actual). */
  readLegal: (storeId: string, at: Date) => Promise<LegalFiscalData | null>
  /** CIIU principal del perfil legal: deriva la actividad cuando `taxActivity` es null. */
  readPrimaryActivity: (storeId: string) => Promise<PrimaryEconomicActivity | null>
}

export const readSettings = async (storeId: string): Promise<Record<string, unknown>> => {
  const rows = await AppConfigurationServices.getAll.execute({
    scope: ConfigurationScope.STORE,
    ownerId: storeId,
    componentName: STORE_SETTINGS_COMPONENT,
    limit: 200,
    offset: 0
  }) as unknown as Array<{ key: string, value: unknown }>

  return Object.fromEntries((Array.isArray(rows) ? rows : []).map(row => [row?.key, row?.value]))
}

const parseSnapshot = (value: unknown): LegalFiscalData | null => {
  const parsed = typeof value === 'string' ? JSON.parse(value) as unknown : value

  return parsed && typeof parsed === 'object' ? parsed as LegalFiscalData : null
}
/**
 * R4.04: la versión con mayor `effectiveFrom <= at` (desempate: la creada después) gana. Antes de la
 * primera versión rige el perfil que esa versión reemplazó (`previousSnapshot`); sin versiones, el
 * perfil legal actual. Así un cambio (inmediato o programado) no altera el perfil de fechas anteriores.
 * H5: las versiones reemplazadas (`supersededAt`: programadas anuladas por un cambio inmediato posterior
 * o canceladas) nunca rigen.
 */
const readLegal = async (storeId: string, at: Date): Promise<LegalFiscalData | null> => {
  const Version = models.StoreTaxProfileVersion.schema(MigrationFolder.Public)
  const current = await Version.findOne({
    where: { idStore: storeId, effectiveFrom: { [Op.lte]: at }, supersededAt: null },
    attributes: ['snapshot'],
    order: [['effectiveFrom', 'DESC'], ['createdAt', 'DESC']],
    raw: true
  }) as { snapshot?: unknown } | null
  const snapshot = current ? parseSnapshot(current.snapshot) : null

  if (snapshot) return snapshot
  const first = await Version.findOne({
    where: { idStore: storeId, supersededAt: null },
    attributes: ['previousSnapshot'],
    order: [['effectiveFrom', 'ASC'], ['createdAt', 'ASC']],
    raw: true
  }) as { previousSnapshot?: unknown } | null
  const before = first ? parseSnapshot(first.previousSnapshot) : null

  if (before) return before

  return await models.StoreLegalProfile.schema(MigrationFolder.Public).findOne({
    where: { idStore: storeId },
    attributes: ['taxRegime', 'isFranchise', 'incResponsible', 'vatResponsible', 'exemptProducer'],
    raw: true
  }) as LegalFiscalData | null
}
const defaultSources: TaxProfileSources = { readSettings, readLegal, readPrimaryActivity }

/**
 * Perfil fiscal de la tienda. Sin cache (lectura barata y debe reflejar cambios al instante).
 * Los errores de lectura se propagan: un perfil incompleto no debe tratarse como "sin impuestos".
 */
export const loadTaxProfile = async (
  storeId: string,
  sources: TaxProfileSources = defaultSources,
  /** Fecha de la venta: resuelve la versión del perfil fiscal vigente (R4.04). */
  now: Date = new Date()
): Promise<TaxProfile> => {
  const [settings, legal, primaryActivity] = await Promise.all([
    sources.readSettings(storeId), sources.readLegal(storeId, now), sources.readPrimaryActivity(storeId)
  ])

  return buildTaxProfile(settings, legal?.taxRegime ?? null, primaryActivity, legal?.isFranchise === true, legal?.incResponsible ?? null, legal?.vatResponsible ?? null, legal?.exemptProducer ?? null)
}
