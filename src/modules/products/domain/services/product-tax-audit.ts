/**
 * R2.07/R2.08 (DAT-9/SEC-4): campos fiscales del producto. Cambiarlos exige el permiso de la
 * configuración fiscal y deja una fila en `product_tax_changes` (anterior, nuevo, actor).
 */
export const PRODUCT_TAX_FIELDS = ['taxCode', 'priceIncludesTax'] as const
export type ProductTaxField = typeof PRODUCT_TAX_FIELDS[number]
export type ProductTaxChangeSource = 'CREATE' | 'EDIT' | 'BULK'

export interface ProductTaxChange {
  field: ProductTaxField
  previousValue: string | null
  nextValue: string | null
}

export interface ProductTaxAudit {
  changes: ProductTaxChange[]
  actorId: string | null
  source: ProductTaxChangeSource
}

export interface ProductTaxChangeRecord extends ProductTaxChange {
  id: string
  pId: string
  actorId: string | null
  source: ProductTaxChangeSource
  createdAt: Date | string
}

/** null, undefined y '' (o blancos) = hereda de la tienda → null; booleanos como 'true'/'false'. */
const normalize = (value: unknown): string | null => {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  const text = String(value).trim()

  return text ? text : null
}

/**
 * Cambios fiscales efectivos entre el producto guardado (`before`, null al crear) y los valores
 * enviados (`after`). Un campo ausente (undefined) no cambia; enviar el mismo valor tampoco.
 */
export const diffProductTax = (
  before: Partial<Record<ProductTaxField, unknown>> | null,
  after: Partial<Record<ProductTaxField, unknown>>
): ProductTaxChange[] =>
  PRODUCT_TAX_FIELDS.flatMap(field => {
    if (after[field] === undefined) return []
    const previousValue = normalize(before?.[field])
    const nextValue = normalize(after[field])

    return previousValue === nextValue ? [] : [{ field, previousValue, nextValue }]
  })
