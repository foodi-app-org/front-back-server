import type { ProductOptionalExtra } from '../entities/product-optional-extra.entity'

/** An optional group and the sub-options chosen in a sale line, as the POS sends them. */
export type UpdateProductOptionalAndSubOptionalInput = Partial<ProductOptionalExtra> & {
  ExtProductFoodsSubOptionalAll?: Array<{
    pId: string
    opExPid: string | null
    idStore: string
    opSubExPid: string
    OptionalSubProName: string
    exCodeOptionExtra: string
    exCode: string
    state: number
    createdAt: string
    updatedAt: string
    check: boolean
  }>
}
