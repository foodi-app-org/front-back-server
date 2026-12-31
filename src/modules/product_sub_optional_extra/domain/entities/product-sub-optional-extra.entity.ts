export enum StateProductSubOptionalExtra {
  ACTIVE = 1,
  INACTIVE = 0,
  ARCHIVED = -1
}

/**
 * Entity representing a SubOptionalExtra product.
 */
export class ProductSubOptionalExtra {
  public exCode: string

  public exCodeOptionExtra: string

  public isCustomSubOpExPid?: boolean

  public opSubExPid?: string

  public OptionalSubProName: string

  public readonly pId: string

  public readonly idStore: string

  public readonly state: StateProductSubOptionalExtra

  public readonly createdAt?: Date

  public readonly updatedAt?: Date

  constructor(props: {
    exCode: string
    exCodeOptionExtra: string
    OptionalSubProName: string
    pId: string
    idStore: string
    isCustomSubOpExPid?: boolean
    state?: number
    createdAt?: Date
    updatedAt?: Date
  }) {
    this.exCode = props.exCode
    this.isCustomSubOpExPid = props.isCustomSubOpExPid
    this.exCodeOptionExtra = props.exCodeOptionExtra
    this.OptionalSubProName = props.OptionalSubProName
    this.pId = props.pId
    this.idStore = props.idStore
    this.state = props.state ?? StateProductSubOptionalExtra.ACTIVE
    this.createdAt = props.createdAt ?? new Date()
    this.updatedAt = props.updatedAt ?? new Date()
  }
}

/**
 * Nombre comparable de una opción: sin espacios sobrantes y sin distinguir
 * mayúsculas ("  BBQ " y "bbq" son la misma opción).
 * @param name Nombre escrito por el comercio.
 * @returns Nombre normalizado.
 */
export const normalizeOptionName = (name: unknown): string =>
  String(name ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('es')

/**
 * ¿Ya existe en la lista otra opción activa con el mismo nombre?
 * @param existing Opciones activas de la lista.
 * @param name Nombre nuevo.
 * @param excludeId Opción que se está renombrando (no cuenta contra sí misma).
 * @returns La opción repetida, o undefined.
 */
export const findDuplicateOption = <T extends { OptionalSubProName?: string | null, opSubExPid?: string | null, exCode?: string | null }>(
  existing: readonly T[],
  name: string,
  excludeId?: string | null
): T | undefined => {
  const target = normalizeOptionName(name)

  return existing.find(option =>
    normalizeOptionName(option.OptionalSubProName) === target &&
    (excludeId == null || (option.opSubExPid !== excludeId && option.exCode !== excludeId)))
}
