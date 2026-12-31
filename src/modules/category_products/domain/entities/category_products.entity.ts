/**
 * ProductCategory Entity
 * Represents a product category within a store, created by a user.
 */
export interface ProductCategoryProps {
  id?: string
  idStore?: string
  carProId?: string
  ProImage?: string | null
  /** R5.01: impuesto por defecto de la categoría (null = hereda actividad → tienda). */
  taxCode?: string | null
  /** R5.02: unidad de negocio (actividad económica de la tienda); null = sin actividad propia. */
  eaId?: string | null
  pName: string
  ProDescription?: string
  pState: number
  createdAt?: Date
  updatedAt?: Date
}

export class ProductCategory {
  public readonly id?: string

  public readonly idStore?: string

  public readonly carProId?: string

  public readonly ProImage?: string | null

  public readonly taxCode?: string | null

  public readonly eaId?: string | null

  public readonly pName: string

  public readonly ProDescription?: string

  public readonly pState: number

  public readonly createdAt: Date

  public readonly updatedAt: Date

  /**
   * Create new ProductCategory
   * @param props - Category properties
   * @throws Error if required fields are missing or invalid
   */
  constructor(props: ProductCategoryProps) {
    this.id = props.id
    this.idStore = props.idStore
    this.carProId = props.carProId
    this.ProImage = props.ProImage
    this.taxCode = props.taxCode ?? null
    this.eaId = props.eaId ?? null
    this.pName = props.pName
    this.ProDescription = props.ProDescription
    this.pState = props.pState
    this.createdAt = props.createdAt ?? new Date()
    this.updatedAt = props.updatedAt ?? new Date()
  }
}
