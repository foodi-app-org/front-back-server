export enum StateProductOptionalExtra {
  ACTIVE = 1,
  INACTIVE = 0,
  ARCHIVED = -1
}
export interface SelectionRules {
  /** Mínimo de opciones a elegir (0 = lista opcional). */
  min: number
  /** Máximo de opciones a elegir (>= 1). */
  max: number
  /** 1 si min >= 1. Se mantiene por compatibilidad con lectores antiguos. */
  required: 0 | 1
}

const toInt = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)

  return Number.isInteger(parsed) ? parsed : null
}

/**
 * Normaliza y valida la regla de selección de una lista:
 * `min <= elegidas <= max`, con `max >= 1` y `min >= 0`.
 *
 * Si no llega `min`, se infiere de `required` (datos previos a la columna).
 * Lanza un error legible cuando la combinación no tiene sentido.
 */
export const resolveSelectionRules = (input: {
  numbersOptionalMin?: unknown
  numbersOptionalOnly?: unknown
  required?: unknown
}): SelectionRules => {
  const max = toInt(input.numbersOptionalOnly) ?? 1
  const legacyRequired = Number(input.required) === 1
  // Toda escritura deriva `required` del mínimo: required=1 con mínimo 0 solo
  // puede ser un dato antiguo (antes de la columna) y significa mínimo 1.
  const explicitMin = toInt(input.numbersOptionalMin)
  const min = explicitMin === null ? (legacyRequired ? 1 : 0) : (legacyRequired && explicitMin === 0 ? 1 : explicitMin)

  if (max < 1) throw new Error('El máximo de opciones debe ser al menos 1.')
  if (min < 0) throw new Error('El mínimo de opciones no puede ser negativo.')
  if (min > max) throw new Error(`El mínimo (${min}) no puede ser mayor que el máximo (${max}).`)

  return { min, max, required: min >= 1 ? 1 : 0 }
}

/**
 * Valida cuántas opciones eligió el cliente en una lista.
 * @returns mensaje de error o null si la selección es válida.
 */
export const validateSelectionCount = (
  listName: string,
  selected: number,
  rules: Pick<SelectionRules, 'min' | 'max'>
): string | null => {
  if (selected < rules.min) {
    return rules.min === 1
      ? `Elige al menos 1 opción en «${listName}».`
      : `Elige al menos ${rules.min} opciones en «${listName}».`
  }
  if (selected > rules.max) {
    return `Puedes elegir máximo ${rules.max} ${rules.max === 1 ? 'opción' : 'opciones'} en «${listName}».`
  }

  return null
}

/**
 * Entity representing an optional extra product.
 */
export class ProductOptionalExtra {
  public readonly opExPid?: string

  public readonly pId: string

  public readonly OptionalProName: string

  public readonly numbersOptionalOnly: number

  public readonly numbersOptionalMin: number

  public readonly code: string

  public readonly pCodeRef?: string

  public readonly required: number

  public readonly idStore: string

  public readonly state: StateProductOptionalExtra

  public readonly createdAt?: Date

  public readonly updatedAt?: Date

  constructor(props: {
    opExPid?: string
    pId: string
    OptionalProName: string
    numbersOptionalOnly: number
    numbersOptionalMin?: number
    code: string
    required: number
    idStore: string
    state?: number
    createdAt?: Date
    updatedAt?: Date
  }) {
    this.opExPid = props.opExPid
    this.pId = props.pId
    this.OptionalProName = props.OptionalProName
    this.numbersOptionalOnly = props.numbersOptionalOnly
    this.numbersOptionalMin = props.numbersOptionalMin ?? (props.required === 1 ? 1 : 0)
    this.code = props.code
    this.required = props.required
    this.idStore = props.idStore
    this.state = props.state ?? StateProductOptionalExtra.ACTIVE
    this.createdAt = props.createdAt ?? new Date()
    this.updatedAt = props.updatedAt ?? new Date()
  }
}

export class PaginationMeta {
  public totalRecords: number

  public totalPages: number

  public currentPage: number

  constructor(totalRecords: number, pageSize: number, currentPage: number) {
    this.totalRecords = totalRecords
    this.totalPages = Math.ceil(totalRecords / pageSize)
    this.currentPage = currentPage
  }
}

/**
 * Paginated response for Product
 */
export class ProductOptionalExtraPagination {
  public success: boolean

  public message: string

  public data: ProductOptionalExtra[]

  public pagination: PaginationMeta

  constructor(
    data: ProductOptionalExtra[],
    totalRecords: number,
    pageSize: number,
    currentPage: number,
    message = 'Data fetched successfully'
  ) {
    this.success = true
    this.message = message
    this.data = data
    this.pagination = new PaginationMeta(totalRecords, pageSize, currentPage)
  }
}
