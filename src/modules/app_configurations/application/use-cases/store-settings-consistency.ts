import { assertConsistentStoreSettings, isTaxResolvableFromSettings } from '../../domain/configuration-schema'
import { ConfigurationScope } from '../../domain/entities/app-configuration.entity'
import type { ConfigurationRepository } from '../../domain/repositories/app-configuration.repository'

const STORE_SETTINGS = 'StoreSettings'

/** CIIU principal del comercio (perfil legal) de una tienda; null si no tiene. */
export type PrimaryCiiuLookup = (storeId: string) => Promise<string | null>

export const noPrimaryCiiu: PrimaryCiiuLookup = async () => null

/** R4.08: país ISO-2 de la tienda (null = sin país); undefined = no se valida. */
export type StoreCountryLookup = (storeId: string) => Promise<string | null | undefined>

export const unknownStoreCountry: StoreCountryLookup = async () => undefined

/** C2: llaves que definen el cálculo de impuestos; editarlas con impuestos activos exige país válido. */
const FISCAL_KEYS: ReadonlySet<string> = new Set(['taxEnabled', 'taxActivity', 'taxDefaultCode', 'pricesIncludeTax', 'deliveryTaxable'])

/**
 * H7: aplica los cambios de StoreSettings (valor; undefined = reset) sobre lo guardado de cada dueño
 * y valida el estado resultante antes de escribir. La actividad puede derivarse del CIIU principal del
 * comercio (perfil legal), así que un comercio con CIIU no necesita elegir taxActivity a mano.
 */
export async function assertStoreSettingsAfter (
  repository: Pick<ConfigurationRepository, 'findAll'>,
  changes: ReadonlyArray<{ scope: ConfigurationScope, ownerId: string, componentName: string, key: string, value: unknown }>,
  primaryCiiu: PrimaryCiiuLookup = noPrimaryCiiu,
  storeCountry: StoreCountryLookup = unknownStoreCountry
): Promise<void> {
  const byOwner = new Map<string, { scope: ConfigurationScope, ownerId: string, values: Record<string, unknown>, wasEnabled: boolean, touchesFiscal: boolean }>()

  for (const change of changes) {
    if (change.componentName !== STORE_SETTINGS) continue
    const id = `${change.scope}:${change.ownerId}`
    let entry = byOwner.get(id)

    if (!entry) {
      const stored = await repository.findAll({ scope: change.scope, ownerId: change.ownerId, componentName: STORE_SETTINGS, limit: 100 })
      const values = Object.fromEntries(stored.map(row => [row.key, row.value]))

      entry = { scope: change.scope, ownerId: change.ownerId, values, wasEnabled: values.taxEnabled === true, touchesFiscal: false }
      byOwner.set(id, entry)
    }
    if (FISCAL_KEYS.has(change.key)) entry.touchesFiscal = true
    if (change.value === undefined) delete entry.values[change.key]
    else entry.values[change.key] = change.value
  }
  for (const { scope, ownerId, values, wasEnabled, touchesFiscal } of byOwner.values()) {
    // El CIIU solo se consulta si hace falta (activar sin taxActivity/taxDefaultCode) y en scope STORE.
    const needsMerchant = values.taxEnabled === true && !isTaxResolvableFromSettings(values) && scope === ConfigurationScope.STORE
    // R4.08: impuestos activos exigen tienda en Colombia. Una tienda sin país registrado (dato legado)
    // solo se rechaza al activarlos, para no bloquear la edición de otras preferencias.
    // C2: con impuestos ya activos (dato legado), el país solo se valida si el cambio toca llaves fiscales.
    const checksCountry = values.taxEnabled === true && scope === ConfigurationScope.STORE && (!wasEnabled || touchesFiscal)
    const found = checksCountry ? await storeCountry(ownerId) : undefined
    const country = found === null && wasEnabled ? undefined : found

    assertConsistentStoreSettings(values, needsMerchant ? await primaryCiiu(ownerId) : null, country)
  }
}
