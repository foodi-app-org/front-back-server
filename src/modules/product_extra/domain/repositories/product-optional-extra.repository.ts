import { ProductExtra, ProductExtraPagination } from '../entities/product-optional-extra.entity'

export interface IProductExtraRepo {
  create(entity: ProductExtra): Promise<ProductExtra | null>
  update(id: string, entity: Partial<ProductExtra>): Promise<ProductExtra | null>
  // updateByCode(code: string, entity: Partial<ProductExtra>): Promise<ProductExtra | null>
  // findByCode(code: string): Promise<ProductExtra | null>
  findById(id: string): Promise<ProductExtra | null>
  getAll(idStore: string): Promise<ProductExtraPagination | null>
  getAllByProductId(id: string): Promise<ProductExtra[] | null>
  /** Complementos eliminados (borrado lógico) de un producto; se pueden restaurar. */
  getDeletedByProductId(id: string): Promise<ProductExtra[] | null>
  getAllInStockByStore(): Promise<ProductExtra[] | null>
}