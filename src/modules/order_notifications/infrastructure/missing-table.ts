/**
 * Comercio aún sin migrar: equivale a no tener avisos. Solo tablas o esquemas; que falte una columna
 * es un fallo que debe verse (`column "x" of relation "y" does not exist`).
 */
export const isMissingTable = (error: unknown): boolean =>
  /no such table|(?<!of )(relation|schema) \S+ does not exist/i.test(error instanceof Error ? error.message : String(error))
