import { isTaxCode } from '@modules/taxes/domain/tax-catalog'

import {
 CategoryChanges, CategoryProductRepository, duplicateCategoryMessage
} from '../../domain/repositories/category_products.repository'

export interface UpdateProductCategoryInput {
  carProId: string
  pName: unknown
  ProDescription?: unknown
  /** R5.01: undefined = sin cambio; null/'' = heredar. */
  taxCode?: unknown
  /** R5.02: undefined = sin cambio; null/'' = sin actividad propia. Debe ser una actividad de la tienda. */
  eaId?: unknown
  /** Lo que mostraba la pantalla al editar: si otra persona ya lo cambió, no se guarda. */
  expected?: { pName?: string | null, ProDescription?: string | null, taxCode?: string | null, eaId?: string | null } | null
}

export const CATEGORY_TAX_FORBIDDEN_MESSAGE =
  'Solo el propietario con permiso de configuración puede cambiar el impuesto o la actividad de la categoría.'

/** '' o blancos = null (hereda); undefined = sin cambio; otro tipo = inválido (false). */
const nullableText = (value: unknown): string | null | undefined | false => {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string') return false

  return value.trim() || null
}
const text = (value: unknown): string => String(value ?? '')
const FIELDS = ['pName', 'ProDescription', 'taxCode', 'eaId'] as const

export interface UpdateProductCategoryResponse {
  success: boolean
  message: string
}

/** Renames / re-describes a category of the current tenant. */
export class UpdateProductCategoryUseCase {
  constructor (
    private readonly repository: CategoryProductRepository,
    /** R5.02: la actividad pertenece a la tienda (store_economic_activities). */
    private readonly isStoreActivity: (eaId: string) => Promise<boolean> = async () => false
  ) {}

  async execute (
    { carProId, pName: rawName, ProDescription: rawDescription, taxCode: rawTaxCode, eaId: rawEaId, expected }: UpdateProductCategoryInput,
    options: { canEditTax?: boolean } = {}
  ): Promise<UpdateProductCategoryResponse> {
    if (typeof carProId !== 'string' || carProId.trim() === '') {
      return { success: false, message: 'La categoría es obligatoria.' }
    }
    const pName = typeof rawName === 'string' ? rawName.trim().replace(/\s+/g, ' ') : ''

    if (pName.length < 2 || pName.length > 120) {
      return { success: false, message: 'El nombre debe tener entre 2 y 120 caracteres.' }
    }
    if (rawDescription != null && typeof rawDescription !== 'string') {
      return { success: false, message: 'La descripción no es válida.' }
    }
    const ProDescription = rawDescription?.trim() ?? ''

    if (ProDescription.length > 1000) {
      return { success: false, message: 'La descripción no puede superar los 1000 caracteres.' }
    }
    const taxCode = nullableText(rawTaxCode)

    if (taxCode === false || (taxCode != null && !isTaxCode(taxCode))) {
      return { success: false, message: 'La categoría de impuesto no es válida.' }
    }
    const eaId = nullableText(rawEaId)

    if (eaId === false) return { success: false, message: 'La actividad económica no es válida.' }

    try {
      const duplicate = await this.repository.getByName(pName)

      if (duplicate && duplicate.carProId !== carProId) {
        return { success: false, message: duplicateCategoryMessage(duplicate.pState) }
      }
      const fiscal: { taxCode?: string | null, eaId?: string | null } = {}

      if (taxCode !== undefined || eaId !== undefined) {
        const existing = await this.repository.findById(carProId)

        if (!existing) return { success: false, message: 'La categoría no existe.' }
        // R2.08 aplicado a la categoría: solo un cambio EFECTIVO exige el permiso (reenviar lo mismo, no).
        if (taxCode !== undefined && taxCode !== (existing.taxCode ?? null)) fiscal.taxCode = taxCode
        if (eaId !== undefined && eaId !== (existing.eaId ?? null)) fiscal.eaId = eaId
        if (Object.keys(fiscal).length && !options.canEditTax) return { success: false, message: CATEGORY_TAX_FORBIDDEN_MESSAGE }
        if (fiscal.eaId && !(await this.isStoreActivity(fiscal.eaId))) {
          return { success: false, message: 'La actividad económica no está registrada en la tienda.' }
        }
      }
      if (expected) return await this.guardedUpdate(carProId, { pName, ProDescription, ...fiscal }, expected)
      const updated = await this.repository.update(carProId, { pName, ProDescription, ...fiscal })

      return updated
        ? { success: true, message: 'Categoría actualizada correctamente.' }
        : { success: false, message: 'La categoría no existe.' }
    } catch {
      return { success: false, message: 'No fue posible actualizar la categoría.' }
    }
  }

  /** Guarda solo lo que la persona cambió respecto a lo que veía; dos cambios de campos distintos conviven. */
  private async guardedUpdate (carProId: string, wanted: CategoryChanges, expected: NonNullable<UpdateProductCategoryInput['expected']>): Promise<UpdateProductCategoryResponse> {
    const changed = FIELDS.filter(field => wanted[field] !== undefined && (expected[field] === undefined || text(wanted[field]) !== text(expected[field])))
    const pick = (source: CategoryChanges | typeof expected): CategoryChanges =>
      Object.fromEntries(changed.filter(field => source[field] !== undefined).map(field => [field, source[field]]))
    const saved = { success: true, message: 'Categoría actualizada correctamente.' }

    if (changed.length > 0 && await this.repository.update(carProId, pick(wanted), pick(expected))) return saved
    const current = await this.repository.findById(carProId)

    if (!current) return { success: false, message: 'La categoría no existe.' }
    // Repetir lo ya guardado no es un choque.
    if (changed.every(field => text(current[field]) === text(wanted[field]))) return saved

    return { success: false, message: `Otra persona cambió esta categoría mientras la editabas: ahora es «${current.pName}». Ciérrala, revisa cómo quedó y vuelve a editarla.` }
  }
}
