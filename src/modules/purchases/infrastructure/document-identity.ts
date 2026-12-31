import {
 literal, where, type WhereOptions
} from 'sequelize'

/**
 * Identidad de un documento del proveedor: prefijo y número pegados, sin mayúsculas/minúsculas, espacios ni guiones.
 * «FE» + «1001», «FE1001» y «fe-1001» son el mismo documento. Se compara contra las columnas guardadas (no contra la
 * clave única) para reconocer también los documentos registrados antes de esta regla. La etiqueta sola no basta: con
 * los dos prefijos escritos y distintos, «SE» + «125» y «SE1» + «25» son documentos diferentes (`sameDocument`).
 */
const clean = (value: string): string => value.toUpperCase().replace(/[\s-]/g, '')

export const documentLabel = (prefix: string | null | undefined, number: string): string => clean(`${prefix ?? ''}${number}`)

export interface DocumentRef { docPrefix?: string | null, docNumber: string }

/** Prefijo escrito: el del campo o, sin él, lo que va antes del primer guion («FE-1001»). Vacío = no se sabe. */
const explicitPrefix = ({ docPrefix, docNumber }: DocumentRef): string => {
  const prefix = clean(docPrefix ?? '')
  const dash = docNumber.indexOf('-')

  return prefix || (dash > 0 ? clean(docNumber.slice(0, dash)) : '')
}

/**
 * El mismo documento: igual etiqueta, salvo que ambos traigan prefijo escrito distinto. Un CUFE distinto no los separa:
 * se copia a mano y una letra equivocada dejaría registrar la misma factura dos veces.
 */
export const sameDocument = (a: DocumentRef, b: DocumentRef): boolean => {
  if (documentLabel(a.docPrefix, a.docNumber) !== documentLabel(b.docPrefix, b.docNumber)) return false
  const [prefixA, prefixB] = [explicitPrefix(a), explicitPrefix(b)]

  return !(prefixA && prefixB && prefixA !== prefixB)
}

/**
 * Claves únicas posibles, de la general a la específica. Se guarda la primera libre: la etiqueta sigue frenando dos
 * registros simultáneos del mismo documento, y uno legítimo con la misma etiqueta usa la que lo distingue.
 */
export const documentKeys = (scope: string, document: DocumentRef): string[] => {
  const label = documentLabel(document.docPrefix, document.docNumber)
  const prefix = explicitPrefix(document)

  return [`${scope}||${label}`, `${scope}|${prefix}|${label.slice(prefix.length)}`]
}

const normalizedColumn = (expression: string) => literal(`UPPER(REPLACE(REPLACE(${expression}, '-', ''), ' ', ''))`)

/** Documentos con `docPrefix` y `docNumber`. Expresión constante: el valor viaja como parámetro escapado por Sequelize. */
export const sameDocumentLabel = (label: string): WhereOptions => where(normalizedColumn('COALESCE("docPrefix", \'\') || "docNumber"'), label)
/** Documentos que solo tienen `docNumber` (notas crédito). */
export const sameDocumentNumber = (label: string): WhereOptions => where(normalizedColumn('"docNumber"'), label)
