import type { Product } from '../entities/products.entity'

/** Campos que se comparan letra por letra: «007» y «7» son valores distintos. */
const TEXT_FIELDS = new Set(['pName', 'pCode', 'ProBarCode', 'ProDescription'])
const FIELD_LABELS: Record<string, string> = {
  pName: 'el nombre',
  ProPrice: 'el precio',
  ProDescuento: 'el precio anterior',
  ValueDelivery: 'el domicilio',
  ProDescription: 'la descripción',
  ProBarCode: 'el código de barras',
  pCode: 'el SKU',
  minStock: 'el stock mínimo',
  maxStock: 'el stock máximo',
  supplyType: 'el tipo de producto',
  measureUnit: 'la unidad de medida',
  taxCode: 'el impuesto',
  priceIncludesTax: 'si el precio incluye impuesto',
  pState: 'el estado',
  carProId: 'la categoría'
}
const MONEY_FIELDS = new Set(['ProPrice', 'ProDescuento', 'ValueDelivery'])
const canonical = (field: string, value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? '1' : '0'
  const text = String(value).trim()

  return !TEXT_FIELDS.has(field) && text !== '' && Number.isFinite(Number(text)) ? String(Number(text)) : text
}
const describe = (field: string, value: unknown): string => {
  const label = FIELD_LABELS[field]

  if (!label) return 'otro dato'
  // Identificadores y códigos internos no le dicen nada a quien edita.
  if (['taxCode', 'priceIncludesTax', 'supplyType', 'measureUnit', 'pState', 'carProId', 'ProDescription'].includes(field)) return label
  if (canonical(field, value) === '') return `${label} (ahora vacío)`

  return `${label} (ahora ${MONEY_FIELDS.has(field) ? `$ ${Number(value).toLocaleString('es-CO')}` : `«${String(value)}»`})`
}

/** Otra persona cambió, desde la lectura, un campo que esta edición también cambia. */
export class ProductChangedError extends Error {
  constructor (readonly fields: string[], current: Partial<Product>) {
    const changed = fields.map(field => describe(field, (current as Record<string, unknown>)[field]))

    super(`Otra persona cambió este producto mientras lo editabas: ${changed.join(', ')}. No se guardó nada. Revisa y guarda de nuevo.`)
    this.name = 'ProductChangedError'
  }
}

const STATE_NAME: Record<number, string> = { 1: 'activo', 0: 'desactivado', [-1]: 'archivado' }

export class ProductStateChangedError extends Error {
  constructor (current: number) {
    super(`Otra persona cambió el estado de este producto: ahora está ${STATE_NAME[current] ?? 'desactivado'}. Actualiza la lista y vuelve a intentarlo.`)
    this.name = 'ProductStateChangedError'
  }
}

/**
 * Campos de `next` cuyo valor guardado (`current`) ya no es el que vio quien edita (`expected`). Si lo guardado ya es
 * lo que se quiere dejar (doble envío), no hay conflicto. Se comparan valores y no `updatedAt`: cada venta lo mueve.
 */
export const conflictingFields = (
  expected: Record<string, unknown>, current: Record<string, unknown>, next: Record<string, unknown>
): string[] => Object.keys(next).filter(field => {
  if (expected[field] === undefined) return false
  const saved = canonical(field, current[field])

  return saved !== canonical(field, expected[field]) && saved !== canonical(field, next[field])
})
