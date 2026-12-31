import {
 col, fn, Op, where
} from 'sequelize'

type SqlFunction = ReturnType<typeof fn>

/** `lower()` de SQLite solo cubre ASCII: las vocales acentuadas se pliegan en los dos tamaños. */
const ACCENTS: ReadonlyArray<[string, string]> = [
  ['á', 'a'], ['Á', 'a'], ['é', 'e'], ['É', 'e'], ['í', 'i'], ['Í', 'i'], ['ó', 'o'], ['Ó', 'o'],
  ['ú', 'u'], ['Ú', 'u'], ['ü', 'u'], ['Ü', 'u']
]

/**
 * Columna sin mayúsculas ni tildes y con la «ñ» después de la «n», para ordenar como en español.
 * Solo las tildes del español: el parser de SQLite no admite más de unos 24 `replace` anidados.
 */
export const foldedForSort = (column: string): SqlFunction =>
  [...ACCENTS, ['ñ', 'n~'], ['Ñ', 'n~']].reduce<SqlFunction>(
    (expression, [from, to]) => fn('replace', expression, from, to),
    fn('lower', fn('coalesce', col(column), ''))
  )

/** Formas de cada letra que cuentan como la misma al buscar. Lo que no está aquí se compara tal cual. */
const VARIANTS: Readonly<Record<string, string>> = {
  a: 'áàâãäå', c: 'ç', e: 'éèêë', i: 'íìîï', n: 'ñ', o: 'óòôõö', u: 'úùûü', y: 'ýÿ'
}
const BASE = new Map(Object.entries(VARIANTS).flatMap(([base, forms]) => [...forms].map((form): [string, string] => [form, base])))
/** Más larga que cualquier nombre o descripción; SQLite rechaza patrones enormes. */
const MAX_TERM = 1000

/**
 * La columna contiene lo que escribió la persona, sin distinguir mayúsculas ni tildes («cafe» encuentra «Café» y al revés).
 * Las variantes van en el patrón y no en la columna: una sola comparación por fila y sin comodines de la persona.
 */
export const containsText = (column: string, search: string, dialect?: string): ReturnType<typeof where> => {
  const sqlite = dialect === 'sqlite'
  const pattern = [...search.normalize('NFC').slice(0, MAX_TERM)].map(char => {
    const lower = char.toLowerCase()
    const base = BASE.get(lower) ?? lower

    if (/^[a-z]$/.test(base)) {
      const forms = base + (VARIANTS[base] ?? '')

      return `[${forms}${forms.toUpperCase()}]`
    }

    return sqlite ? char.replace(/[*?[]/, '[$&]') : char.replace(/[\\^$.*+?()[\]{}|]/, '\\$&')
  }).join('')

  return sqlite ? where(col(column), 'GLOB', `*${pattern}*`) : where(col(column), Op.regexp, pattern)
}
