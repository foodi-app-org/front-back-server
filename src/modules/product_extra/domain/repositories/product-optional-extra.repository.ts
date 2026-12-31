import { ProductExtra, ProductExtraPagination } from '../entities/product-optional-extra.entity'

/** Un complemento eliminado impide cobrar las cuentas que lo llevan. */
export class ExtraInOpenAccountsError extends Error {
  constructor (readonly tabs: number, readonly orders: number) {
    super([tabs > 0 && `${tabs} ${tabs === 1 ? 'cuenta abierta' : 'cuentas abiertas'}`, orders > 0 && `${orders} ${orders === 1 ? 'pedido en espera' : 'pedidos en espera'}`].filter(Boolean).join(' y '))
    this.name = 'ExtraInOpenAccountsError'
  }
}

export interface IProductExtraRepo {
  create(entity: ProductExtra, transaction?: unknown): Promise<ProductExtra | null>
  /** Elimina (borrado lógico) si no tiene existencias ni valor en inventario; `null` = los tiene y no se tocó. */
  /** Lanza `ExtraInOpenAccountsError` si una cuenta o pedido abierto lo lleva y `allowOpenAccounts` no es true. */
  deactivateIfEmpty(id: string, allowOpenAccounts?: boolean): Promise<ProductExtra | null>
  update(id: string, entity: Partial<ProductExtra>, transaction?: unknown): Promise<ProductExtra | null>
  // updateByCode(code: string, entity: Partial<ProductExtra>): Promise<ProductExtra | null>
  // findByCode(code: string): Promise<ProductExtra | null>
  findById(id: string, transaction?: unknown): Promise<ProductExtra | null>
  getAll(idStore: string): Promise<ProductExtraPagination | null>
  getAllByProductId(id: string): Promise<ProductExtra[] | null>
  /** Complementos eliminados (borrado lógico) de un producto; se pueden restaurar. */
  getDeletedByProductId(id: string): Promise<ProductExtra[] | null>
  getAllInStockByStore(): Promise<ProductExtra[] | null>
}
