import type { PaginationMeta,PaginationOptions } from '../../../../shared/infrastructure/persistence/generic-service/pagination/types'
import { ProductCategory } from '../entities/category_products.entity'

/** Otra categoría (activa o archivada) ya usa el nombre. */
export class DuplicateCategoryError extends Error {}

/** Una archivada no se ve en la lista: se dice dónde está. La pantalla reconoce «con este nombre» para señalar el campo. */
export const duplicateCategoryMessage = (pState?: number | null): string => pState === -1
  ? 'Ya existe una categoría archivada con este nombre. Restáurala desde «Archivadas» o usa otro nombre.'
  : 'Ya existe una categoría con este nombre.'

/** Campos editables; ausente = no se toca. */
export interface CategoryChanges { pName?: string, ProDescription?: string, taxCode?: string | null, eaId?: string | null }

export type CategorySortField = 'NAME' | 'STATE' | 'CREATED' | 'UPDATED'

/** Un criterio de orden sobre toda la lista. */
export interface CategorySort { field: CategorySortField, direction: 'ASC' | 'DESC' }

export interface CategoryListFilters { search?: string, pState?: number, sort?: CategorySort[] }

/** Categorías por estado en todo el comercio; `total` no incluye las archivadas. */
export interface CategoryStateCounts { total: number, active: number, inactive: number, archived: number }

/** Categoría del listado con sus productos activos. */
export type CategoryListItem = ProductCategory & { productCount: number }

export interface CategoryProductsPage {
  success: boolean
  message: string
  data: CategoryListItem[]
  pagination: PaginationMeta
  nextCursor?: string | null
  stateCounts: CategoryStateCounts
}

/**
 * Repository contract for ProductCategory operations
 */
export interface CategoryProductRepository {
  create(data: ProductCategory): Promise<ProductCategory>
  getAll(): Promise<ProductCategory[] | []>
  getByName(name: string): Promise<ProductCategory | null>
    /**
   * Retrieves categories with products applying filters.
   * @param filters - Search and filter params.
   * @returns An object with total count and product categories.
   */
  getCatProductsWithProduct(
    filters: {
      search?: string
      min?: number
      max?: number
      gender?: string[]
      desc?: string[]
      categories?: string[]
      idStore?: string
    }
  ): Promise<{ totalCount: number; catProductsWithProduct: ProductCategory[] }>
  /**
   * Retrieves a single category by its primary key (`carProId`).
   * @param carProId - Category identifier.
   * @returns The category or null when it does not exist.
   */
  findById(carProId: string): Promise<ProductCategory | null>
  /**
   * Updates the editable fields of a category, only while the `expected` ones still hold the value that was read.
   * @returns `true` when a row was updated.
   */
  update(carProId: string, data: CategoryChanges, expected?: CategoryChanges): Promise<boolean>
  /**
   * Sets the lifecycle state (`pState`) of a category.
   * @returns `true` when a row was updated.
   */
  setState(carProId: string, pState: number): Promise<boolean>
  // update(id: string, data: Partial<ProductCategory>): Promise<ProductCategory | null>
  // delete(id: string): Promise<void>
  getPaginated(
    idStore: string,
    pagination: PaginationOptions,
    filters?: CategoryListFilters
  ): Promise<CategoryProductsPage>
}
