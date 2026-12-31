import { QueryProductFoodsAllArgs } from 'generated/graphql'

import { AvailableProduct } from '../entities/available_product.entity'
import { Product, ProductPagination } from '../entities/products.entity'
import type { InventoryStatusFilter, InventorySummary } from '../services/inventory-summary.service'
import type { ProductTaxAudit, ProductTaxChangeRecord } from '../services/product-tax-audit'

/** Métricas por producto que enriquecen el listado (una consulta agrupada por página). */
export interface ProductListMetrics {
  /** Unidades vendidas netas: pedidos concluidos menos devoluciones completadas. */
  totalSold: number
  /** Adicionales activos: extras + opcionales. */
  extrasCount: number
  /** Disponibilidad horaria activa (días y rangos). */
  availability: AvailableProduct[]
}

/** Qué métricas del listado calcular; cada una es una consulta aparte. */
export interface ProductListMetricsSelection {
  sold: boolean
  extras: boolean
  availability: boolean
}

/** Default para callers sin selección explícita: todas (comportamiento previo). */
export const ALL_PRODUCT_LIST_METRICS: ProductListMetricsSelection = Object.freeze({
  sold: true,
  extras: true,
  availability: true
})

/** Comprobaciones que solo valen con el producto bloqueado. */
export interface ProductWriteGuard {
  /** Valores que vio quien edita: si un campo que cambia ya no los tiene, se rechaza (ProductChangedError). */
  expected?: Record<string, unknown>
  /** El producto deja de estar activo: misma regla que `disableProductWithInventory`. */
  disable?: { canApprove: boolean }
}

export interface ProductListFilters {
  categories?: string[]
  pState?: number
  priceMin?: number
  priceMax?: number
  orderBy?: string[]
  /** R4.01: solo productos con taxCode null (heredan el impuesto por defecto). */
  taxUnclassified?: boolean
  /** Estado de inventario (regla vendible del listado) o solo "con control de stock". */
  stockStatus?: InventoryStatusFilter
}

/**
 * Repository contract for Product operations.
 */
export interface ProductRepository {
  /** R2.07: `taxAudit` se inserta en la misma transacción que el producto. */
  create(data: Product, taxAudit?: ProductTaxAudit): Promise<Product | null>
  findCode(pCodeRef: string): Promise<Product | null>
  /** Mayor consecutivo de SKU generado (formato {CAT}-{NNNNNN}); 0 si no hay. */
  getLastSkuSequence(): Promise<number>

  findByProBarCode(ProBarCode: string): Promise<Product | null>
  findAnyByProBarCode(ProBarCode: string, idStore?: string): Promise<Product | null>

  getAll(
    idStore: string,
    pagination: { page: number; max: number },
    search?: QueryProductFoodsAllArgs['search'],
    filters?: ProductListFilters
  ): Promise<ProductPagination | null>

  findById(id: string): Promise<Product | null>

  getAllByCategoryId(categoryId: string): Promise<Product[] | null>

  /** Con `guard` la escritura se comprueba con el producto bloqueado; lanza y no guarda nada si no procede. */
  update(id: string, data: Partial<Product>, taxAudit?: ProductTaxAudit, guard?: ProductWriteGuard): Promise<Product | null>

  /** R2.07: historial de cambios fiscales del producto. */
  listTaxChanges?(pId: string, page: { page: number, max: number }): Promise<{ total: number, rows: ProductTaxChangeRecord[] }>

  /** Indicadores del catálogo sobre el mismo conjunto filtrado que `getAll` (sin estado de inventario). */
  getInventorySummary?(idStore: string, search?: string, filters?: ProductListFilters): Promise<InventorySummary>

  /** R4.01: productos no archivados sin `taxCode` propio. */
  listUnclassified?(page: { page: number, max: number }): Promise<{ total: number, rows: Product[] }>

  /**
   * Actualiza únicamente el estado del producto.
   * No filtra por el estado actual, permitiendo activar productos inactivos
   * o cambiar productos archivados.
   */
  updateStatusProduct(
    pId: string,
    pState: number,
    actor?: { canApprove: boolean, expectedState?: number }
  ): Promise<Product | null>

  findByProductAndStore(pId: string, idStore: string): Promise<Product | null>

  /** Un horario por producto y día: repetir un día lo actualiza. Todos los días o ninguno. */
  registerAvailableDays(items: Partial<AvailableProduct>[]): Promise<AvailableProduct[]>

  getAvailableProductsByProduct(
    pId: string,
    idStore?: string
  ): Promise<AvailableProduct[]>

  /**
   * Métricas del listado para los productos de una página (opcional en dobles de test).
   * Solo consulta las métricas de `selection`; `idStore` acota la disponibilidad.
   */
  getListMetrics?(
    pIds: string[],
    selection?: ProductListMetricsSelection,
    idStore?: string
  ): Promise<Map<string, ProductListMetrics>>

  syncAvailableProductSchedule(
    pId: string,
    idStore: string,
    input: Partial<AvailableProduct>[]
  ): Promise<AvailableProduct[]>

  // Sold products
  createProductSold(
    originalPid: string,
    pCodeRef: string,
    product: Partial<Product>
  ): Promise<Product | null>

  getAllProductSoldByPCodeRef(
    pCodeRef: string
  ): Promise<Product[] | null>
}
