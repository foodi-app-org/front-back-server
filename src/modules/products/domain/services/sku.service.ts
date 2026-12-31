/**
 * SKU interno del producto (`pCode`) con formato `{CAT}-{NNNNNN}`, p. ej. `HAM-000123`.
 *
 * - `CAT`: 3 letras de la categoría al momento de crear (sin tildes, en mayúsculas).
 *   Es solo una pista: el SKU NO cambia si luego cambia la categoría.
 * - `NNNNNN`: consecutivo de TODO el comercio (no por categoría), con ceros a la
 *   izquierda; garantiza unicidad aunque dos categorías compartan prefijo.
 */

export const SKU_DIGITS = 6
export const DEFAULT_SKU_PREFIX = 'PRD'
/** SKUs generados por el sistema (para calcular el siguiente consecutivo). */
export const GENERATED_SKU_PATTERN = /^[A-Z]{3}-(\d{6,})$/

export const DUPLICATE_SKU_MESSAGE =
  'Ya existe un producto con este SKU en tu tienda. Usa otro SKU o déjalo vacío para generarlo automáticamente.'

/** "Hamburguesas" → "HAM", "Ñoquis" → "NOQ", "7up" → "UPX", sin categoría → "PRD". */
export const buildSkuPrefix = (categoryName?: string | null): string => {
  const letters = String(categoryName ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '')

  if (letters === '') return DEFAULT_SKU_PREFIX

  return letters.slice(0, 3).padEnd(3, 'X')
}

export const formatSku = (prefix: string, sequence: number): string =>
  `${prefix}-${String(Math.max(1, Math.floor(sequence))).padStart(SKU_DIGITS, '0')}`

/** SKU escrito a mano: sin espacios extremos y en mayúsculas. */
export const normalizeSku = (value?: string | null): string =>
  String(value ?? '').trim().toUpperCase()

/** Consecutivo de un SKU generado (`HAM-000123` → 123); null si no tiene ese formato. */
export const parseSkuSequence = (value?: string | null): number | null => {
  const match = GENERATED_SKU_PATTERN.exec(String(value ?? ''))

  return match ? Number(match[1]) : null
}

/**
 * Genera el siguiente SKU libre. `exists` protege contra SKUs manuales que ya
 * ocupen el número o contra creaciones simultáneas.
 */
export const generateUniqueSku = async ({
  prefix,
  lastSequence,
  exists,
  maxAttempts = 20
}: {
  prefix: string
  lastSequence: number
  exists: (sku: string) => Promise<boolean>
  maxAttempts?: number
}): Promise<string> => {
  let sequence = Math.max(0, Math.floor(lastSequence)) + 1

  for (let attempt = 0; attempt < maxAttempts; attempt++, sequence++) {
    const candidate = formatSku(prefix, sequence)

    if (!(await exists(candidate))) return candidate
  }
  throw new Error('No fue posible generar un SKU único. Inténtalo de nuevo.')
}
