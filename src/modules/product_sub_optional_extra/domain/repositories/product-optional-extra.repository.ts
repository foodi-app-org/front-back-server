import { ProductSubOptionalExtra } from '../entities/product-sub-optional-extra.entity'

/** Opción eliminada (borrado lógico) con el grupo al que pertenecía, para consultarla y restaurarla. */
export interface DeletedProductOption {
  opSubExPid: string
  OptionalSubProName: string
  exCode: string | null
  /** Grupo de opciones (p. ej. «De tomar»); null si el grupo ya no existe. */
  groupId: string | null
  groupName: string | null
  /** Estado del grupo: 1 activo, 0 eliminado. Una opción de un grupo eliminado no se ve aunque se restaure. */
  groupState: number | null
  updatedAt: string | null
}

export interface IProductSubOptionalExtraRepo {
  getDeletedByProductId(pId: string): Promise<DeletedProductOption[]>
  create(entity: ProductSubOptionalExtra): Promise<ProductSubOptionalExtra | null>
  findByExCode(exCode: string): Promise<ProductSubOptionalExtra | null>
  updateByExCode(opSubExPid: string, update: Partial<ProductSubOptionalExtra>): Promise<ProductSubOptionalExtra | null>
  getAllByExtraCode(exCodeOptionExtra: string): Promise<ProductSubOptionalExtra[] | null>

  findByCode(
    opSubExPid: string
  ): Promise<ProductSubOptionalExtra | null>

  finByopSubExPid(
    opSubExPid: string
  ): Promise<ProductSubOptionalExtra | null>

  updateByOpSubExPid(
    opSubExPid: string,
    update: Partial<ProductSubOptionalExtra>
  ): Promise<ProductSubOptionalExtra | null>
}
