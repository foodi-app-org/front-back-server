import { StoreRepository } from '../../domain/repositories/store.repository'

/** Editable store information (all fields optional: only sent ones change). */
export interface UpdateStoreInfoInput {
  storeName?: string | null
  description?: string | null
  storePhone?: string | null
  emailStore?: string | null
  siteWeb?: string | null
  addressStore?: string | null
  neighborhoodStore?: string | null
  cId?: string | null
  dId?: string | null
  ctId?: string | null
  deliveryTimeMinutes?: number | null
  catStore?: string | null
}

export interface UpdateStoreInfoResult {
  success: boolean
  message: string
  errors?: Array<{ path: string[], message: string }> | null
}

type LocationRow = Record<string, unknown> | null

/** Reads one row of the geographic catalog by id. */
export interface LocationLookupPort {
  city(ctId: string): Promise<LocationRow>
  department(dId: string): Promise<LocationRow>
  country(cId: string): Promise<LocationRow>
}

/** Reads one category of the store catalog by id. */
export interface CategoryLookupPort {
  execute(catStore: string): Promise<{ cState: number } | null>
}

/** `cState` of a category that can be chosen. */
const ACTIVE_CATEGORY = 1
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const PHONE = /^\+?[\d\s()-]{7,20}$/
const URL_LIKE = /^(https?:\/\/)?[\w-]+(\.[\w-]+)+([/?#][^\s]*)?$/i
const text = (value: unknown): string => String(value ?? '').trim()

/**
 * Updates the public information of the store (name, contact, address,
 * location, category and delivery time).
 *
 * - Only the fields present in the input are written.
 * - Every field is validated; nothing is written when one is invalid.
 * - The location must be consistent: the city belongs to the department and
 *   the department to the country.
 * - Writes the tenant and the public copy of the store (getStore reads the
 *   public one), like the delivery time does.
 */
export class UpdateStoreInfoUseCase {
  constructor (
    private readonly storeRepository: StoreRepository,
    private readonly publicStoreRepository: StoreRepository,
    private readonly locations: LocationLookupPort,
    private readonly categories: CategoryLookupPort
  ) {}

  async execute (storeId: string, input: UpdateStoreInfoInput): Promise<UpdateStoreInfoResult> {
    if (!storeId) {
      return { success: false, message: 'No hay un comercio activo.' }
    }

    const errors: Array<{ path: string[], message: string }> = []
    const data: Record<string, unknown> = {}
    const has = (key: keyof UpdateStoreInfoInput): boolean => Object.prototype.hasOwnProperty.call(input ?? {}, key)

    if (has('storeName')) {
      const value = text(input.storeName)

      if (value.length < 2 || value.length > 80) errors.push({ path: ['storeName'], message: 'El nombre debe tener entre 2 y 80 caracteres.' })
      else data.storeName = value
    }
    if (has('emailStore')) {
      const value = text(input.emailStore).toLowerCase()

      if (!EMAIL.test(value) || value.length > 120) errors.push({ path: ['emailStore'], message: 'Ingresa un correo válido.' })
      else data.emailStore = value
    }
    if (has('storePhone')) {
      const value = text(input.storePhone)

      if (!PHONE.test(value)) errors.push({ path: ['storePhone'], message: 'Ingresa un teléfono válido (7 a 20 dígitos).' })
      else data.storePhone = value
    }
    if (has('siteWeb')) {
      const value = text(input.siteWeb)

      if (value && (!URL_LIKE.test(value) || value.length > 200)) errors.push({ path: ['siteWeb'], message: 'Ingresa una dirección web válida.' })
      else data.siteWeb = value || null
    }
    for (const [key, label] of [['description', 'La descripción'], ['addressStore', 'La dirección'], ['neighborhoodStore', 'El barrio']] as const) {
      if (!has(key)) continue
      const value = text(input[key])

      if (value.length > 255) errors.push({ path: [key], message: `${label} admite máximo 255 caracteres.` })
      else data[key] = value || null
    }
    if (has('deliveryTimeMinutes') && input.deliveryTimeMinutes !== null && input.deliveryTimeMinutes !== undefined) {
      const minutes = Number(input.deliveryTimeMinutes)

      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) errors.push({ path: ['deliveryTimeMinutes'], message: 'El tiempo de entrega debe estar entre 1 y 60 minutos.' })
      else data.deliveryTimeMinutes = minutes
    }

    if (has('catStore')) {
      const catStore = text(input.catStore)
      const category = catStore ? await this.categories.execute(catStore) : null

      if (Number(category?.cState) !== ACTIVE_CATEGORY) errors.push({ path: ['catStore'], message: 'Selecciona una categoría válida.' })
      else data.catStore = catStore
    }

    if (has('cId') || has('dId') || has('ctId')) {
      const cId = text(input.cId)
      const dId = text(input.dId)
      const ctId = text(input.ctId)

      if (!cId || !dId || !ctId) {
        errors.push({ path: ['ctId'], message: 'Selecciona país, departamento y ciudad.' })
      } else {
        const [country, department, city] = await Promise.all([
          this.locations.country(cId),
          this.locations.department(dId),
          this.locations.city(ctId)
        ])

        if (!country || !department || !city || String(department.cId) !== cId || ![String(department.code_dId ?? ''), String(department.dId ?? '')].includes(String(city.dId))) {
          errors.push({ path: ['ctId'], message: 'La ubicación seleccionada no es válida.' })
        } else {
          // Stores keep the department code, like the merchant registration does.
          Object.assign(data, { cId, dId: String(department.code_dId ?? dId), ctId })
        }
      }
    }

    if (errors.length > 0) {
      return { success: false, message: errors[0].message, errors }
    }
    if (Object.keys(data).length === 0) {
      return { success: false, message: 'No hay cambios para guardar.' }
    }

    try {
      const [tenant, publicCopy] = await Promise.all([
        this.storeRepository.update(storeId, data),
        this.publicStoreRepository.update(storeId, data)
      ])

      if (!tenant && !publicCopy) {
        return { success: false, message: 'No se encontró el comercio.' }
      }

      return { success: true, message: 'Información de la tienda actualizada.' }
    } catch {
      return { success: false, message: 'No se pudo actualizar la información de la tienda.' }
    }
  }
}
