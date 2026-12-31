import type { TaxActivity } from './tax-profile'

/** Código CIIU Rev. 4 A.C. de 4 dígitos (misma forma que valida merchant_legal: CIIU_CODE). */
const CIIU_CODE = /^\d{4}$/
/** División 56 (5611, 5612, 5613, 5619, 5621, 5629, 5630): restaurantes, cafeterías, bares y catering. */
const FOOD_SERVICE_DIVISION = '56'

/**
 * Pura: actividad fiscal derivada del CIIU principal del perfil legal.
 * División 56 → RESTAURANT_INC; cualquier otro CIIU válido → RETAIL_IVA; sin CIIU (o malformado) → null.
 */
export const activityFromCiiu = (code: string | null | undefined): TaxActivity | null => {
  const ciiu = typeof code === 'string' ? code.trim() : ''

  if (!CIIU_CODE.test(ciiu)) return null

  return ciiu.startsWith(FOOD_SERVICE_DIVISION) ? 'RESTAURANT_INC' : 'RETAIL_IVA'
}

/** R5.07 (PRD-7): tipo de ítem del producto (solo dato; no cambia el impuesto). */
export const ITEM_TYPES = ['BIEN', 'SERVICIO'] as const
export type ItemType = typeof ITEM_TYPES[number]

export const isItemType = (value: unknown): value is ItemType => (ITEM_TYPES as readonly unknown[]).includes(value)

/** Default del tipo de ítem según la actividad: restaurante (división 56) → SERVICIO; otra o sin actividad → BIEN. */
export const defaultItemType = (activity: TaxActivity | null): ItemType => activity === 'RESTAURANT_INC' ? 'SERVICIO' : 'BIEN'
