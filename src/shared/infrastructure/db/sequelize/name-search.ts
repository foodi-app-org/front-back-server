import { fn, type Utils } from 'sequelize'

/**
 * Equivalencias para buscar nombres sin distinguir tildes. `lower()` de SQLite solo convierte ASCII,
 * así que mayúsculas y minúsculas acentuadas se pliegan aparte. La ñ es una letra propia.
 */
export const NAME_FOLDS: ReadonlyArray<readonly [string, string]> = [['Á', 'a'], ['á', 'a'], ['É', 'e'], ['é', 'e'], ['Í', 'i'], ['í', 'i'], ['Ó', 'o'], ['ó', 'o'], ['Ú', 'u'], ['ú', 'u'], ['Ü', 'u'], ['ü', 'u'], ['Ñ', 'ñ']]
export const foldName = (text: string): string => NAME_FOLDS.reduce((value, [from, to]) => value.split(from).join(to), text.normalize('NFC').toLowerCase())

/** Misma normalización de nombres para índices, filtros y orden tanto en SQLite como en PostgreSQL. */
export const foldedNameColumn = (column: Utils.Col | Utils.Fn): Utils.Fn =>
  NAME_FOLDS.reduce((expression, [from, to]) => fn('replace', expression, from, to), fn('lower', column))
