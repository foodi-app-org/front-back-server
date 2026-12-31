import {
 col, fn, literal, Op, where as sqWhere, type WhereOptions
} from 'sequelize'

/** Escapa comodines de LIKE para que la búsqueda sea literal. */
export const escapeLikeTerm = (value: string): string => value.replace(/[\\%_]/g, '\\$&')

/** Normaliza el término de búsqueda: recorta y colapsa espacios. */
export const normalizeSearchTerm = (value: string | undefined): string =>
  (value ?? '').replace(/\s+/g, ' ').trim()

const SEARCH_FIELDS = ['clientName', 'clientLastName', 'ccClient', 'clientNumber', 'email']

/**
 * Condición de búsqueda parcial, sin distinguir mayúsculas, compatible con PostgreSQL y SQLite.
 * El término siempre viaja como parámetro.
 */
export const buildClientSearchCondition = (term: string, dialect: string | undefined): WhereOptions => {
  if (dialect === 'postgres') {
    const pattern = `%${escapeLikeTerm(term)}%`

    return {
      [Op.or]: [
        ...SEARCH_FIELDS.map(field => ({ [field]: { [Op.iLike]: pattern } })),
        sqWhere(fn('concat', col('clientName'), ' ', col('clientLastName')), { [Op.iLike]: pattern })
      ]
    }
  }

  // SQLite (Local First): no existe ILIKE ni escape por defecto en LIKE.
  // instr() busca el texto literal (sin comodines).
  const needle = term.toLowerCase()
  const contains = (expression: ReturnType<typeof fn> | ReturnType<typeof literal>) =>
    sqWhere(fn('instr', fn('lower', expression), needle), { [Op.gt]: 0 })

  return {
    [Op.or]: [
      ...SEARCH_FIELDS.map(field => contains(fn('coalesce', col(field), ''))),
      contains(literal('coalesce("clientName", \'\') || \' \' || coalesce("clientLastName", \'\')'))
    ]
  }
}
