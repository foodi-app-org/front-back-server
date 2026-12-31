import { QueryProductFoodsAllArgs } from 'generated/graphql'

import { ProductPagination } from '../../domain/entities/products.entity'
import {
  ALL_PRODUCT_LIST_METRICS,
  ProductListFilters,
  ProductListMetricsSelection,
  ProductRepository
} from '../../domain/repositories/products.repository'

/**
 * Use case responsible for listing products with optional filters.
 */
export class GetAllProductsAllUseCase {
  constructor(
    private readonly productRepository: ProductRepository
  ) { }

  /**
   * Lists products for a store applying search + dynamic filters.
   *
   * @param idStore - Store identifier (tenant/schema).
   * @param pagination - Page + page size.
   * @param search - Optional free-text search.
   * @param filters - Optional structured filters (categories, price range, state, order).
   * @param metrics - Métricas a adjuntar (las pide el resolver según la selección
   *   GraphQL). Sin valor se calculan todas, para no romper callers existentes.
   * @returns Paginated product result or null.
   */
  async execute(
    idStore: string,
    pagination: { page: number; max: number },
    search?: QueryProductFoodsAllArgs['search'],
    filters?: ProductListFilters,
    metrics: ProductListMetricsSelection = ALL_PRODUCT_LIST_METRICS
  ): Promise<ProductPagination | null> {
    const value = search?.trim() ?? undefined
    const created = await this.productRepository.getAll(
      String(idStore),
      pagination,
      value,
      filters
    )

    await this.attachListMetrics(created, metrics, String(idStore))

    return created
  }

  /**
   * Adjunta a cada fila de la página `totalSold`, `extrasCount` y la
   * disponibilidad (`getAllAvailableProduct`, que el resolver de campo respeta
   * si ya viene resuelta), solo las de `selection`. Si falla, el listado se
   * devuelve sin métricas.
   */
  private async attachListMetrics(
    result: ProductPagination | null,
    selection: ProductListMetricsSelection,
    idStore: string
  ): Promise<void> {
    const rows = (result?.data ?? []) as unknown as Array<Record<string, unknown> & { dataValues?: Record<string, unknown> }>

    if (rows.length === 0 || typeof this.productRepository.getListMetrics !== 'function') return
    if (!selection.sold && !selection.extras && !selection.availability) return
    try {
      const ids = rows.map(row => String((row.dataValues ?? row).pId ?? '')).filter(Boolean)
      const metrics = await this.productRepository.getListMetrics(ids, selection, idStore || undefined)

      for (const row of rows) {
        const entry = metrics.get(String((row.dataValues ?? row).pId ?? ''))

        if (!entry) continue
        if (selection.sold) row.totalSold = entry.totalSold
        if (selection.extras) row.extrasCount = entry.extrasCount
        if (selection.availability) row.getAllAvailableProduct = entry.availability
      }
    } catch (error) {
      console.error('GetAllProductsAllUseCase.attachListMetrics:', error instanceof Error ? error.message : error)
    }
  }
}
