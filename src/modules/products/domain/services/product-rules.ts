export const CATEGORY_NOT_FOUND_MESSAGE = 'La categoría elegida ya no existe o está desactivada. Elige otra.'

/** Una categoría desactivada o archivada no recibe productos. */
export const isCategoryUsable = (category: { pState?: unknown } | null | undefined): boolean => Boolean(category) && Number(category?.pState ?? 1) === 1

/** Mensaje si el mínimo supera al máximo; null si están bien o no hay máximo. */
export const stockLimitsProblem = (minStock: unknown, maxStock: unknown): string | null => {
  if (maxStock === null || maxStock === undefined || maxStock === '') return null
  const minimum = Number(minStock ?? 0)

  return Number(maxStock) < minimum ? `El stock máximo debe ser al menos ${minimum}, el stock mínimo.` : null
}
