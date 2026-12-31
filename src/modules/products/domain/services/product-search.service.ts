/**
 * Plan de búsqueda del catálogo (`productFoodsAll`), independiente del motor.
 *
 * Toda búsqueda conserva el criterio histórico por nombre (subcadena de `pName`,
 * mismas reglas de mayúsculas/acentos que `LIKE`) y suma coincidencias EXACTAS por
 * código (`pId`, `pCode`, `ProBarCode`), que se resuelven con índices B-tree.
 * Lo que cambia según el término es CÓMO se encuentra la subcadena:
 *
 * - `partial`: 3+ caracteres sin comodines → índice de texto (FTS5 trigram en SQLite,
 *   pg_trgm en PostgreSQL). Un trigrama necesita 3 caracteres consecutivos.
 * - `short`: 1–2 caracteres, o un término con comodines `%`/`_` (el `LIKE` histórico los
 *   interpreta como comodines y el índice de trigramas no puede atenderlos) → recorrido
 *   acotado por la página (`LIMIT`) con el predicado `LIKE` de siempre.
 *
 * El término se normaliza igual que antes (espacios colapsados) y se recorta.
 */
export type ProductSearchKind = 'partial' | 'short'

export interface ProductSearchPlan {
  kind: ProductSearchKind
  /** Término normalizado (sin espacios extremos, espacios internos colapsados). */
  term: string
}

/** Longitud mínima (en caracteres Unicode, no unidades UTF-16) que atiende un índice de trigramas. */
export const TRIGRAM_MIN_LENGTH = 3

const LIKE_WILDCARDS = /[%_]/

/** Normaliza el término como lo hacía la búsqueda histórica; `''` si no hay nada que buscar. */
export const normalizeProductSearchTerm = (raw: unknown): string =>
  typeof raw === 'string' || typeof raw === 'number' ? String(raw).replace(/\s+/g, ' ').trim() : ''

/** Decide la estrategia para un término; `null` cuando no hay búsqueda. */
export const planProductSearch = (raw: unknown): ProductSearchPlan | null => {
  const term = normalizeProductSearchTerm(raw)

  if (!term) return null
  const length = [...term].length
  const kind: ProductSearchKind = length >= TRIGRAM_MIN_LENGTH && !LIKE_WILDCARDS.test(term) ? 'partial' : 'short'

  return { kind, term }
}
