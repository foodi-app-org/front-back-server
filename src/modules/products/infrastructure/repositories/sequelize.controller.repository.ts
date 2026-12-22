import { getTenantName, removeTenantPrefix } from '@shared/utils/tenant.utils'
import { fn, col, literal, Op, QueryTypes, where as sqlWhere } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { DuplicateBarcodeError } from '../../domain/errors/duplicate-barcode.error'
import type { ProductTaxAudit, ProductTaxChangeRecord } from '../../domain/services/product-tax-audit'
import { PRODUCT_TAX_CHANGES_TABLE } from '../db/sequelize/migrations/ddl/20261201100000-create-product-tax-changes'
import type { Transaction } from 'sequelize'

import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { GenericService } from '../../../../shared/infrastructure/persistence'
import { AvailableProduct } from '../../domain/entities/available_product.entity'
import {
  Product,
  ProductPagination,
  StateProduct
} from '../../domain/entities/products.entity'
import {
  ProductRepository,
  ProductListFilters,
  type ProductWriteGuard
} from '../../domain/repositories/products.repository'
import { normalizeBarcode } from '../../domain/services/barcode.service'
import { parseSkuSequence } from '../../domain/services/sku.service'
import { planProductSearch } from '../../domain/services/product-search.service'
import { buildProductSearchWhere } from '../db/sequelize/product-search.where'
import {
  applyReservations,
  reservedMatching,
  toInventorySummary,
  type InventoryStatusFilter,
  type InventorySummary
} from '../../domain/services/inventory-summary.service'
import type { StockSnapshot } from '../../domain/services/stock-status.service'
import { loadLowStockThreshold } from '../low-stock-threshold.reader'
import { inventorySummaryAggregates, physicalStatusSql } from './product-inventory-summary.sql'
import { SequelizeCashRepository } from '../../../cash_management/infrastructure/repositories/sequelize-cash.repository'
import { DisableProductError, lockDisableImpact } from '../../../stock/application/use-cases/disable-product-inventory.usecase'
import { conflictingFields, ProductChangedError, ProductStateChangedError } from '../../domain/services/product-edit-conflict'
import { InventoryLots } from '../../../stock/infrastructure/lots/inventory-lots'
import { loadActiveReservations } from '../../../stock/infrastructure/reservations/availability.loader'
import { StateProductAvailable } from '../db/sequelize/models/sequelize-available-product.model'
import { type SaleHistoryViews, type SalePartitionTables, saleHistoryViewsFor, salePartitionKeys, salePartitionSubset, salePartitionTables, unionPerPartition } from '../../../status_order/infrastructure/persistence/sale-history.views'
import { hasRollup as hasSaleRollup, rollupProductUnits, SALE_ROLLUP } from '../../../sales/infrastructure/persistence/sale-rollup'
import { ORDER_STATUS_TYPE_MODEL } from '../../../status_order_types/infrastructure/db/sequelize/models/sequelize-status_orders_types.model'
import { EXTRA_PRODUCT_MODEL } from '../../../product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra.model'
import { PRODUCT_OPTIONAL_EXTRA_MODEL } from '../../../product_optional_extra/infrastructure/db/sequelize/models/sequelize-product-optional-extra.model'
import {
  ALL_PRODUCT_LIST_METRICS,
  type ProductListMetrics,
  type ProductListMetricsSelection
} from '../../domain/repositories/products.repository'

/** Umbral de stock bajo y reservas activas por producto (pId → unidades). */
interface InventoryContext {
  lowStockThreshold: number
  reserved: Map<string, number>
}

/** Pedido concluido (order_status_types.state), misma regla que reportes y dashboard. */
const ORDER_STATE_CONCLUDED = 4
/** Estado activo de extras (exState) y opcionales (state). */
const EXTRA_STATE_ACTIVE = 1

/** Nombre de tabla calificado por tenant: `"<tenant>.<tabla>"`. */
const tenantTable = (tenant: string, table: string) => `"${tenant}.${table}"`

/**
 * SQL de unidades vendidas netas por producto del catálogo (pedidos concluidos − devoluciones
 * completadas) sobre el historial ligero (ADR-P10), partición por partición: las líneas del producto
 * por su índice (productId) y el estado de su venta en sale_index. Replacements: `concluded`, `ids`.
 * Exportado para test de integración.
 */
export const listMetricsSoldSql = (tenant: string, parts: readonly SalePartitionTables[]): string => {
  const t = (table: string) => tenantTable(tenant, table)
  return `
        SELECT "pId", SUM("units") AS "units"
        FROM (
          ${unionPerPartition(parts, p => `
          SELECT l."productId" AS "pId", l."quantity" AS "units"
          FROM ${p.line} l
          INNER JOIN ${p.index} i ON i."partitionKey" = '${p.key}' AND i."saleNo" = l."saleNo"
          INNER JOIN ${t(ORDER_STATUS_TYPE_MODEL)} ty ON ty."idStatus" = i."idStatus"
          WHERE ty."state" = :concluded AND l."productId" IN (:ids)
          UNION ALL
          SELECT l."productId" AS "pId", -ri."quantity" AS "units"
          FROM ${t('sale_refunds')} r
          INNER JOIN ${t('sale_refund_items')} ri ON ri."refundId" = r."id"
          INNER JOIN ${p.index} o ON o."saleId" = r."saleId" AND o."partitionKey" = '${p.key}'
          INNER JOIN ${t(ORDER_STATUS_TYPE_MODEL)} ty ON ty."idStatus" = o."idStatus"
          INNER JOIN ${p.line} l ON l."lineId" = ri."shoppingCartId"
          WHERE r."status" = 'COMPLETED' AND ty."state" = :concluded AND l."productId" IN (:ids)`,
          'SELECT NULL AS "pId", 0 AS "units" WHERE 1 = 0')}
        ) lines
        GROUP BY "pId";
        `
}

/**
 * Units of COMPLETED refunds of concluded sales per product (negative), the refund half of
 * `listMetricsSoldSql`: it starts from the refunds, so it does not grow with the sale history.
 * Replacements: `concluded`, `ids`.
 */
export const listMetricsRefundedSql = (tenant: string, parts: ReadonlyArray<Pick<SalePartitionTables, 'key' | 'index' | 'line'>>): string => {
  const t = (table: string) => tenantTable(tenant, table)
  return `
        SELECT "pId", SUM("units") AS "units"
        FROM (
          ${unionPerPartition(parts as readonly SalePartitionTables[], p => `
          SELECT l."productId" AS "pId", -ri."quantity" AS "units"
          FROM ${t('sale_refunds')} r
          INNER JOIN ${t('sale_refund_items')} ri ON ri."refundId" = r."id"
          INNER JOIN ${p.index} o ON o."saleId" = r."saleId" AND o."partitionKey" = '${p.key}'
          INNER JOIN ${t(ORDER_STATUS_TYPE_MODEL)} ty ON ty."idStatus" = o."idStatus"
          INNER JOIN ${p.line} l ON l."lineId" = ri."shoppingCartId"
          WHERE r."status" = 'COMPLETED' AND ty."state" = :concluded AND l."productId" IN (:ids)`,
          'SELECT NULL AS "pId", 0 AS "units" WHERE 1 = 0')}
        ) lines
        GROUP BY "pId";
        `
}

/**
 * SQL de adicionales activos por `pId` (extras exState + opcionales state).
 * Replacements: `active`, `ids`. Exportado para test de integración.
 */
export const listMetricsExtrasSql = (tenant: string): string => {
  const t = (table: string) => tenantTable(tenant, table)
  return `
        SELECT "pId", SUM("total") AS "total"
        FROM (
          SELECT "pId", COUNT(*) AS "total" FROM ${t(EXTRA_PRODUCT_MODEL)}
          WHERE "exState" = :active AND "pId" IN (:ids) GROUP BY "pId"
          UNION ALL
          SELECT "pId", COUNT(*) AS "total" FROM ${t(PRODUCT_OPTIONAL_EXTRA_MODEL)}
          WHERE "state" = :active AND "pId" IN (:ids) GROUP BY "pId"
        ) extras
        GROUP BY "pId";
        `
}

/** Replacements de cada consulta de métricas (exportados para el test). */
export const LIST_METRICS_REPLACEMENTS = Object.freeze({
  concluded: ORDER_STATE_CONCLUDED,
  active: EXTRA_STATE_ACTIVE
})
import type { SequelizeProductModel } from '../db/sequelize/models/sequelize-product.model'
import { QueryProductFoodsAllArgs } from 'generated/graphql'

import { isDuplicateBarcodeError } from './duplicate-barcode.detector'

const rethrowProductWriteError = (e: unknown): never => {
  if (e instanceof ProductChangedError || e instanceof DisableProductError) throw e
  if (isDuplicateBarcodeError(e)) throw new DuplicateBarcodeError()
  if (e instanceof Error) throw new Error(e.message)
  throw new Error(String(e))
}

export class SequelizeProductRepository implements ProductRepository {
  private readonly genericService: GenericService<SequelizeProductModel>
  private readonly tenant: string


  constructor(tenant?: string) {
    this.tenant = tenant ?? MigrationFolder.Public
    this.genericService = new GenericService(models.Product)
  }


  async create(data: Product, taxAudit?: ProductTaxAudit): Promise<Product | null> {
    try {
      return await this.withTaxAudit(taxAudit, async transaction => {
        const created = await models.Product.schema(this.tenant).create({
          ...data,
          pCode: data.pCode ?? uuidv4(),
          pName: String(data.pName),
          pState: data.pState ?? StateProduct.ACTIVE,
          createdAt: new Date(),
          updatedAt: new Date()
        }, { transaction })
        // R7.01 (INV-12): el saldo inicial entra al kardex en la misma transacción (stock = Σ delta).
        const initialStock = Number(created.get('stock') ?? 0)
        if (created.get('manageStock') && initialStock !== 0) {
          const movementId = uuidv4()
          await models.StockHistory.schema(this.tenant).create({
            id: movementId,
            pId: String(created.get('pId')),
            delta: initialStock,
            type: 'RESTOCK',
            meta: JSON.stringify({ initial: true, reason: 'initial-stock' }),
            createdAt: new Date(),
            updatedAt: new Date()
          }, { transaction, returning: false })
          if (transaction) {
            await new InventoryLots(removeTenantPrefix(this.tenant), transaction).apply({
              unit: { unitType: 'PRODUCT', unitId: String(created.get('pId')) }, delta: initialStock, movementId, source: null, meta: { initial: true }
            })
          }
        }
        return { result: created, pId: created?.pId ?? null }
      }, true)
    } catch (e) {
      return rethrowProductWriteError(e)
    }
  }

  /**
   * R2.07: ejecuta la escritura del producto y, si hay cambios fiscales, inserta su historial en
   * la MISMA transacción (o se guardan ambos o ninguno). Sin cambios fiscales ni `transactional`
   * no abre transacción.
   */
  private async withTaxAudit<T>(
    taxAudit: ProductTaxAudit | undefined,
    write: (transaction?: Transaction) => Promise<{ result: T, pId: string | null }>,
    transactional = false
  ): Promise<T> {
    if (!taxAudit?.changes.length && !transactional) return (await write()).result
    const sequelize = models.Product.sequelize
    if (!sequelize) throw new Error('Sequelize instance is not available for Product')
    return sequelize.transaction(async transaction => {
      const { result, pId } = await write(transaction)
      await this.writeTaxAudit(taxAudit, pId, transaction)
      return result
    })
  }

  private async writeTaxAudit(taxAudit: ProductTaxAudit | undefined, pId: string | null, transaction: Transaction): Promise<void> {
    if (!pId || !taxAudit?.changes.length) return
    const createdAt = new Date()
    await models.Product.sequelize!.getQueryInterface().bulkInsert(
      { tableName: PRODUCT_TAX_CHANGES_TABLE, schema: this.tenant },
      taxAudit.changes.map(change => ({
        id: uuidv4(), pId, ...change, actorId: taxAudit.actorId, source: taxAudit.source, createdAt
      })),
      { transaction }
    )
  }

  /** R2.07: historial fiscal del producto, del más reciente al más antiguo. */
  async listTaxChanges(pId: string, page: { page: number, max: number }): Promise<{ total: number, rows: ProductTaxChangeRecord[] }> {
    const sequelize = models.Product.sequelize
    if (!sequelize) throw new Error('Sequelize instance is not available for Product')
    const table = tenantTable(this.tenant, PRODUCT_TAX_CHANGES_TABLE)
    const [rows, counted] = await Promise.all([
      sequelize.query<ProductTaxChangeRecord>(
        `SELECT * FROM ${table} WHERE "pId" = :pId ORDER BY "createdAt" DESC LIMIT :limit OFFSET :offset`,
        { type: QueryTypes.SELECT, replacements: { pId, limit: page.max, offset: (page.page - 1) * page.max } }
      ),
      sequelize.query<{ total: number | string }>(
        `SELECT COUNT(*) AS "total" FROM ${table} WHERE "pId" = :pId`,
        { type: QueryTypes.SELECT, replacements: { pId } }
      )
    ])
    return { total: Number(counted[0]?.total ?? 0), rows }
  }

  /**
   * R4.01 (PRD-19): productos activos o inactivos (no archivados) sin categoría fiscal propia
   * (`taxCode` null): heredan el impuesto por defecto de la tienda.
   */
  async listUnclassified(page: { page: number, max: number }): Promise<{ total: number, rows: Product[] }> {
    const { count, rows } = await models.Product.schema(this.tenant).findAndCountAll({
      where: { taxCode: null, pState: { [Op.ne]: StateProduct.ARCHIVED } },
      order: [['pName', 'ASC']],
      limit: page.max,
      offset: (page.page - 1) * page.max
    })
    return { total: count, rows }
  }

  /**
   * Mayor consecutivo de SKU generado (`XXX-000123`) en la tienda, incluidos
   * productos eliminados para no reutilizar sus SKUs. 0 si no hay ninguno.
   */
  async getLastSkuSequence(): Promise<number> {
    const rows = await models.Product.schema(this.tenant).findAll({
      attributes: ['pCode'],
      where: { pCode: { [Op.like]: '___-%' } },
      order: [
        // Primero por longitud (más dígitos = mayor) y luego por la parte numérica.
        [fn('length', col('pCode')), 'DESC'],
        [fn('substr', col('pCode'), 5), 'DESC']
      ],
      limit: 200,
      raw: true
    }) as unknown as Array<{ pCode?: string | null }>
    return rows.reduce((max, row) => Math.max(max, parseSkuSequence(row.pCode) ?? 0), 0)
  }

  async findCode(pCodeRef: string): Promise<Product | null> {
    try {
      const scheduleStore = models.Product.schema(this.tenant).findOne({
        where: { pCode: String(pCodeRef) }
      })
      return scheduleStore
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  /**
   * Whitelist of columns allowed in dynamic `orderBy` to avoid SQL injection
   * through arbitrary field names. Add new sortable columns here as needed.
   */
  private static readonly SORTABLE_FIELDS = new Set<string>([
    'ProPrice',
    'ProStar',
    'ProQuantity',
    'pName',
    'createdAt',
    'updatedAt',
    'ValueDelivery'
  ])

  /**
 * Actualiza el estado de un producto independientemente de su estado actual.
 *
 * Importante:
 * - No utiliza findById(), porque ese método solamente encuentra productos activos.
 * - Busca por pId dentro del schema del tenant.
 * - No elimina físicamente el producto.
 * - Permite activar, desactivar y archivar.
 */
  async updateStatusProduct(
    pId: string,
    pState: number,
    actor: { canApprove: boolean, expectedState?: number } = { canApprove: false }
  ): Promise<Product | null> {
    const storeId = removeTenantPrefix(this.tenant)
    return await new SequelizeCashRepository(storeId).transaction(async (port, transaction) => {
      // Buscar sin filtrar por pState.
      const product = await models.Product.schema(this.tenant).findOne({ where: { pId }, transaction, lock: transaction.LOCK.UPDATE })
      if (!product) return null
      const current = Number(product.get('pState'))
      if (current === pState) return product.get({ plain: true }) as Product
      if (actor.expectedState !== undefined && actor.expectedState !== current) throw new ProductStateChangedError(current)
      if (pState !== StateProduct.ACTIVE) await lockDisableImpact(port, storeId, pId, actor, { allowArchived: true })

      // Actualizar exclusivamente el estado.
      await product.update({ pState: pState as StateProduct }, { transaction })

      return product.get({ plain: true }) as Product
    })
  }

  /**
   * Translates a reusable filter object into a Sequelize `where` fragment and
   * an ordered `orderFields` list consumed by the GenericService.
   */
  private buildFilterClauses(filters?: ProductListFilters): {
    where: Record<string, unknown>
    orderFields: Array<{ field: string; direction: 'ASC' | 'DESC' }>
  } {
    const where: Record<string, unknown> = {}
    const orderFields: Array<{ field: string; direction: 'ASC' | 'DESC' }> = []

    if (!filters) return { where, orderFields }

    // Categories → carProId IN (...)
    if (Array.isArray(filters.categories) && filters.categories.length > 0) {
      where.carProId = { [Op.in]: filters.categories }
    }

    // R4.01 (PRD-19): solo productos sin categoría fiscal propia (heredan la de la tienda).
    if (filters.taxUnclassified === true) {
      where.taxCode = null
    }

    // Explicit state override (otherwise the caller default applies)
    if (typeof filters.pState === 'number') {
      where.pState = filters.pState
    }

    // Price range on ProPrice
    const priceClause: Record<symbol, number> = {}
    if (typeof filters.priceMin === 'number') priceClause[Op.gte] = filters.priceMin
    if (typeof filters.priceMax === 'number') priceClause[Op.lte] = filters.priceMax
    if (Object.getOwnPropertySymbols(priceClause).length > 0) {
      where.ProPrice = priceClause
    }

    // Dynamic ordering: 'FIELD:ASC' | 'FIELD:DESC'
    if (Array.isArray(filters.orderBy)) {
      for (const raw of filters.orderBy) {
        if (!raw || typeof raw !== 'string') continue
        const [field, dirRaw] = raw.split(':')
        if (!SequelizeProductRepository.SORTABLE_FIELDS.has(field)) continue
        const direction = String(dirRaw).toUpperCase() === 'DESC' ? 'DESC' : 'ASC'
        orderFields.push({ field, direction })
      }
    }

    return { where, orderFields }
  }

  /**
   * WHERE del listado (estado por defecto, búsqueda híbrida, categorías, fiscal, precio y estado de
   * inventario). Compartido por `getAll` y `getInventorySummary`: los indicadores cuentan exactamente
   * el mismo conjunto que pagina el listado.
   */
  private async listWhere(
    idStore: string,
    search: string | undefined,
    filters: ProductListFilters | undefined,
    inventory: InventoryContext | null
  ): Promise<{ where: Record<string | symbol, unknown>, orderFields: Array<{ field: string; direction: 'ASC' | 'DESC' }>, fallbackSearch?: string }> {
    const { where: builtWhere, orderFields } = this.buildFilterClauses(filters)
    // Explicit state with the default order: compare through `+"pState"` so the planner walks the
    // (createdAt, pId, pState) index (filter + offset inside the index) instead of reading the state
    // index and sorting the whole catalog (1 M, pState = 1, deep page: 33 s). With a custom order the
    // (pState, pName) index may serve the order itself, so the plain column is kept.
    const { pState: explicitState, ...filterWhere } = builtWhere
    const stateClause = explicitState === undefined
      ? null
      : orderFields.length === 0
        ? sqlWhere(literal('+"pState"'), Op.eq, explicitState as number)
        : { pState: explicitState }
    // Hybrid search (name via FTS5/pg_trgm or LIKE + exact codes), built here instead of the generic
    // substring search so each kind of term uses its own index. See product-search.where.ts.
    const plan = planProductSearch(search)
    const sequelize = models.Product.sequelize
    const searchWhere = plan && sequelize ? await buildProductSearchWhere(sequelize, getTenantName(idStore), plan) : null
    const statusFilter = filters?.stockStatus
    const andClauses: unknown[] = [
      // Default: only active/positive-state products, unless a filter overrides pState. The unary `+`
      // keeps the planner off the (pState, pName) index for this range: through it a text search reads
      // the whole index plus each row (1 M bench: p95 88 ms vs 17 ms scanning the table).
      stateClause ?? sqlWhere(literal('+"pState"'), Op.gt, 0),
      ...(searchWhere ? [searchWhere] : [])
    ]

    if (statusFilter && inventory) andClauses.push(await this.inventoryStatusWhere(statusFilter, inventory))

    return {
      where: { [Op.and]: andClauses, ...filterWhere },
      orderFields,
      // Fallback when the ORM has no connection to plan with: the generic substring search.
      ...(plan && !searchWhere ? { fallbackSearch: plan.term } : {})
    }
  }

  /** Umbral de la tienda y reservas activas de productos: solo cuando un filtro/indicador los usa. */
  private async inventoryContext(idStore: string): Promise<InventoryContext> {
    const [lowStockThreshold, reservations] = await Promise.all([
      loadLowStockThreshold(idStore),
      loadActiveReservations(idStore)
    ])
    const reserved = new Map<string, number>()

    for (const [key, quantity] of reservations) {
      if (key.startsWith('PRODUCT:') && quantity > 0) reserved.set(key.slice('PRODUCT:'.length), quantity)
    }

    return { lowStockThreshold, reserved }
  }

  /** Filas (de las reservadas) para reclasificarlas por lo vendible; acotado por las reservas activas. */
  private async reservedRows(ids: string[], where?: Record<string | symbol, unknown>): Promise<Array<StockSnapshot & { pId: string }>> {
    if (ids.length === 0) return []

    return await models.Product.schema(this.tenant).findAll({
      attributes: ['pId', 'stock', 'manageStock', 'minStock', 'maxStock'],
      where: { [Op.and]: [{ pId: { [Op.in]: ids } }, ...(where ? [where] : [])] },
      raw: true
    }) as unknown as Array<StockSnapshot & { pId: string }>
  }

  /**
   * Estado de inventario en SQL: las filas sin reservas activas por su estado físico; las reservadas
   * (pocas: cuentas abiertas) por su estado vendible, calculado con la regla del dominio.
   */
  private async inventoryStatusWhere(filter: InventoryStatusFilter, inventory: InventoryContext): Promise<unknown> {
    const physical = literal(physicalStatusSql(filter, inventory.lowStockThreshold))
    const reservedIds = [...inventory.reserved.keys()]

    if (filter === 'MANAGED' || filter === 'UNMANAGED' || reservedIds.length === 0) return physical
    const matching = reservedMatching(filter, await this.reservedRows(reservedIds), inventory.reserved, inventory.lowStockThreshold)

    return {
      [Op.or]: [
        { [Op.and]: [{ pId: { [Op.notIn]: reservedIds } }, physical] },
        ...(matching.length ? [{ pId: { [Op.in]: matching } }] : [])
      ]
    }
  }

  /**
   * Indicadores del catálogo sobre el mismo conjunto que el listado (búsqueda, categorías, fiscal),
   * sin el filtro de estado de inventario: un recorrido con agregación condicional + corrección de
   * las filas con reservas activas. Ver docs/bench/product-inventory-summary.md.
   */
  async getInventorySummary(idStore: string, search?: string, filters?: ProductListFilters): Promise<InventorySummary> {
    const inventory = await this.inventoryContext(idStore)
    const { stockStatus: _ignored, orderBy: _order, ...scope } = filters ?? {}
    const { where, fallbackSearch } = await this.listWhere(idStore, search, scope, null)
    const scopedWhere = fallbackSearch
      ? { ...where, [Op.or]: [{ pName: { [Op.like]: `%${fallbackSearch}%` } }] }
      : where
    const [row] = await models.Product.schema(this.tenant).findAll({
      attributes: inventorySummaryAggregates(inventory.lowStockThreshold).map(([alias, expression]) => [literal(expression), alias]),
      where: scopedWhere,
      raw: true
    }) as unknown as Array<Record<string, unknown>>
    const physical = toInventorySummary(row)
    const reservedIds = [...inventory.reserved.keys()]

    if (reservedIds.length === 0) return physical

    return applyReservations(physical, await this.reservedRows(reservedIds, scopedWhere), inventory.reserved, inventory.lowStockThreshold)
  }

  async getAll(
    idStore: string,
    pagination: { page: number; max: number } | undefined,
    search?: QueryProductFoodsAllArgs['search'],
    filters?: ProductListFilters
  ): Promise<ProductPagination> {
    try {
      const inventory = filters?.stockStatus ? await this.inventoryContext(idStore) : null
      const { where, orderFields, fallbackSearch } = await this.listWhere(idStore, search ?? undefined, filters, inventory)
      const result = await this.genericService.getAll({
        searchFields: ['pName', 'pId'],
        pagination: pagination ?? { page: 1, max: 100 },
        idStore,
        ...(orderFields.length > 0 ? { orderFields } : {}),
        where: {
          ...where,
          ...(fallbackSearch ? { search: fallbackSearch } : {})
        }
      })
      // ensure shape expected by GraphQL (same fallback logic que antes)

      if (!result || typeof result !== 'object') {
        const fallbackMeta = {
          totalRecords: 0,
          totalPages: 0,
          currentPage: pagination?.page ?? 1,
          pageSize: pagination?.max ?? 0,
          mode: (pagination as any)?.mode ?? 'offset'
        }
        return {
          success: false,
          message: 'No data',
          data: [],
          pagination: fallbackMeta
        } as unknown as ProductPagination
      }

      if ((result as any).pagination == null) {
        (result as any).pagination = {
          totalRecords: 0,
          totalPages: 0,
          currentPage: pagination?.page ?? 1,
          pageSize: pagination?.max ?? 0,
          mode: (pagination as any)?.mode ?? 'offset'
        }
      }

      return result as ProductPagination
    } catch (e) {
      const fallbackMeta = {
        totalRecords: 0,
        totalPages: 0,
        currentPage: pagination?.page ?? 1,
        pageSize: pagination?.max ?? 0,
        mode: (pagination as any)?.mode ?? 'offset'
      }
      return {
        success: false,
        message: e instanceof Error ? e.message : 'Unknown error',
        data: [],
        pagination: fallbackMeta
      } as unknown as ProductPagination
    }
  }

  async findById(id: string): Promise<Product | null> {
    try {
      const product = await models.Product.schema(this.tenant).findOne({
        where: {
          pId: id,
          pState: StateProduct.ACTIVE
        },
        raw: true
      })
      return product
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  /**
   * Busca un producto ACTIVO por su código de barras dentro del tenant actual.
   * - Escapa al schema del tenant (`this.tenant`), nunca consulta otra tienda.
   * - Normaliza el código (trim, preserva ceros/alfanuméricos) para que la
   *   comparación sea exacta y no falle por espacios/saltos de línea del lector.
   * - Filtra por `pState: ACTIVE` para no devolver productos inactivos/eliminados.
   */
  async findByProBarCode(barcode: string): Promise<Product | null> {
    try {
      const normalized = normalizeBarcode(barcode)
      if (!normalized) {
        return null
      }
      const product = await models.Product.schema(this.tenant).findOne({
        where: {
          ProBarCode: normalized,
          pState: StateProduct.ACTIVE
        },
        raw: true
      })
      return product ?? null
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  /**
   * Variante sin filtro de estado: usada para validar unicidad al crear/editar
   * (el código puede existir en un producto inactivo y aun así colisionar con
   * el índice único). Devuelve el producto en cualquier estado.
   *
   * Unicidad POR TIENDA: la consulta ya está aislada al schema del tenant
   * (= una tienda). Cuando se provee `idStore`, se filtra además por esa
   * columna para alinear con el índice único compuesto `(idStore, ProBarCode)`
   * y quedar a prueba de futuro (varias tiendas en un mismo schema).
   */
  async findAnyByProBarCode(barcode: string, idStore?: string): Promise<Product | null> {
    try {
      const normalized = normalizeBarcode(barcode)
      if (!normalized) {
        return null
      }
      const where: Record<string, unknown> = { ProBarCode: normalized }
      if (idStore) {
        where.idStore = idStore
      }
      const product = await models.Product.schema(this.tenant).findOne({
        where,
        raw: true
      })
      return product ?? null
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  /**
   * Get all active products by category that are associated and available today.
   *
   * @param {string} categoryId - The category id to filter products.
   * @returns {Promise<Product[] | null>} - List of products or null if not found.
   */
  async getAllByCategoryId(categoryId: string): Promise<Product[] | null> {
    // `constraints: false` evita que Sequelize genere una llave foránea física
    // cross-schema (pId -> public.product_models) que rompe el modelo multi-tenant
    // por schema. La integridad referencial se valida en el use case de creación.
    models.Product.hasMany(models.AvailableProduct, { foreignKey: 'pId', constraints: false })
    models.AvailableProduct.belongsTo(models.Product, { foreignKey: 'pId', constraints: false })
    // 00:00 - 23:59 format
    try {
      const products = await models.Product.schema(this.tenant).findAll({
        where: {
          carProId: categoryId,
          pState: StateProduct.ACTIVE
        },
        include: [{
          model: models.AvailableProduct.schema(this.tenant),
          where: {
            state: StateProductAvailable.ACTIVE
          },
          required: false
        }]
      })

      if (!products || products.length === 0) {
        return null
      }

      return products

    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  /** Escritura con comprobaciones: producto bloqueado, revisado y guardado en una sola transacción. */
  private async guardedUpdate(id: string, data: Partial<Product>, taxAudit: ProductTaxAudit | undefined, guard: ProductWriteGuard): Promise<Product | null> {
    const storeId = removeTenantPrefix(this.tenant)
    return await new SequelizeCashRepository(storeId).transaction(async (port, transaction) => {
      if (guard.disable) await lockDisableImpact(port, storeId, id, guard.disable)
      const fields = Object.keys(data).filter(field => field in models.Product.getAttributes())
      const row = await models.Product.schema(this.tenant).findOne({ attributes: ['pId', ...fields], where: { pId: id }, transaction, lock: transaction.LOCK.UPDATE })
      if (!row) return null
      const current = row.get({ plain: true }) as Product
      if (guard.expected) {
        const conflicts = conflictingFields(guard.expected, current as unknown as Record<string, unknown>, data as Record<string, unknown>)
        if (conflicts.length) throw new ProductChangedError(conflicts, current)
      }
      await row.update(data, { transaction })
      await this.writeTaxAudit(taxAudit, id, transaction)
      return row.get({ plain: true }) as Product
    })
  }

  async update(id: string, data: Partial<Product>, taxAudit?: ProductTaxAudit, guard?: ProductWriteGuard): Promise<Product | null> {
    try {
      if (guard) return await this.guardedUpdate(id, data, taxAudit, guard)
      return await this.withTaxAudit(taxAudit, async transaction => {
        const [affectedCount, updatedRows] = await models.Product.schema(this.tenant).update(data, {
          where: { pId: id },
          returning: true,
          transaction
        })
        if (!affectedCount || !updatedRows || updatedRows.length === 0) {
          return { result: null, pId: id }
        }
        return { result: updatedRows[0], pId: id }
      })
    } catch (e) {
      return rethrowProductWriteError(e)
    }
  }
  async findByProductAndStore(pId: string, idStore: string): Promise<Product | null> {
    try {
      const product = await models.Product.schema(this.tenant).findOne({
        where: {
          pId,
          idStore
        }
      })
      if (!product) {
        return null
      }
      return product
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async registerAvailableDays(items: Partial<AvailableProduct>[]): Promise<AvailableProduct[]> {
    const model = models.AvailableProduct.schema(this.tenant)
    return await new SequelizeCashRepository(removeTenantPrefix(this.tenant)).transaction(async (_port, transaction) => {
      const saved: AvailableProduct[] = []
      // El producto bloqueado ordena dos envíos simultáneos del mismo horario.
      for (const pId of [...new Set(items.map(item => String(item.pId)))].sort()) {
        await models.Product.schema(this.tenant).findOne({ attributes: ['pId'], where: { pId }, transaction, lock: transaction.LOCK.UPDATE })
      }
      for (const item of items) {
        const existing = await model.findOne({
          where: { pId: item.pId, idStore: item.idStore, dayAvailable: item.dayAvailable, state: StateProductAvailable.ACTIVE }, transaction
        })
        const row = existing
          ? await existing.update({ startDate: item.startDate, endDate: item.endDate }, { transaction })
          : await model.create({ ...item }, { transaction })
        saved.push(row)
      }
      return saved
    })
  }

  /**
   * Métricas del listado para una página de productos, sin N+1: hasta tres
   * consultas agrupadas por `pId` (vendidas, adicionales, disponibilidad), solo
   * las marcadas en `selection` (default: todas). Sin ninguna, no consulta.
   * Vendidas = unidades en pedidos concluidos − unidades devueltas en
   * devoluciones completadas (misma regla que el reporte "Más vendidos").
   * `idStore` acota la disponibilidad igual que `getAvailableProductsByProduct`.
   */
  async getListMetrics(
    pIds: string[],
    selection: ProductListMetricsSelection = ALL_PRODUCT_LIST_METRICS,
    idStore?: string
  ): Promise<Map<string, ProductListMetrics>> {
    const metrics = new Map<string, ProductListMetrics>()
    const ids = [...new Set(pIds.filter(Boolean))]
    if (ids.length === 0) return metrics
    if (!selection.sold && !selection.extras && !selection.availability) return metrics
    for (const id of ids) metrics.set(id, { totalSold: 0, extrasCount: 0, availability: [] })

    const sequelize = models.Product.sequelize
    if (!sequelize) throw new Error('Sequelize instance is not available')

    const availabilityWhere: Record<string, unknown> = {
      pId: { [Op.in]: ids },
      state: StateProductAvailable.ACTIVE
    }
    if (idStore) availabilityWhere.idStore = idStore

    const [soldRows, extraRows, availability] = await Promise.all([
      selection.sold ? this.soldUnits(ids) : Promise.resolve([]),
      selection.extras
        ? sequelize.query<{ pId: string; total: number | string | null }>(
          listMetricsExtrasSql(this.tenant),
          { type: QueryTypes.SELECT, replacements: { active: LIST_METRICS_REPLACEMENTS.active, ids } }
        )
        : Promise.resolve([]),
      selection.availability
        ? models.AvailableProduct.schema(this.tenant).findAll({
          where: availabilityWhere,
          order: [['dayAvailable', 'ASC'], ['startDate', 'ASC']],
          raw: true
        }) as unknown as Promise<AvailableProduct[]>
        : Promise.resolve([] as AvailableProduct[])
    ])

    for (const row of soldRows) {
      const entry = metrics.get(row.pId)
      if (entry) entry.totalSold = Math.max(0, Number(row.units ?? 0))
    }
    for (const row of extraRows) {
      const entry = metrics.get(row.pId)
      if (entry) entry.extrasCount = Number(row.total ?? 0)
    }
    for (const row of availability ?? []) {
      const entry = row.pId ? metrics.get(String(row.pId)) : undefined
      if (entry) entry.availability.push(row)
    }
    return metrics
  }

  /**
   * Lists the availability schedule for a product.
   * - Filters only ACTIVE records.
   * - Scopes by `idStore` when provided (safer in multi-tenant reads).
   * - Orders by weekday (`dayAvailable`) and then by `startDate`.
   * Returns an empty array (never null) so callers can treat "no schedule"
   * as "available all week" without extra null checks.
   */
  async getAvailableProductsByProduct(pId: string, idStore?: string): Promise<AvailableProduct[]> {
    if (!pId) {
      return []
    }

    try {
      const where: Record<string, unknown> = {
        pId,
        state: StateProductAvailable.ACTIVE
      }

      if (idStore) {
        where.idStore = idStore
      }

      const rows = await models.AvailableProduct.schema(this.tenant).findAll({
        where,
        order: [
          ['dayAvailable', 'ASC'],
          ['startDate', 'ASC']
        ],
        raw: true
      })

      return rows ?? []
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  /**
   * Replaces the full availability schedule of a product with `input`.
   * Reconciles per weekday (`dayAvailable`), which matches how the UI models
   * a product's weekly schedule (one configurable row per day):
   *   - day present in input and in DB  -> UPDATE its time range.
   *   - day present in input but not DB  -> CREATE it.
   *   - day in DB but not in input       -> DELETE it.
   * Runs inside a transaction so the schedule never ends up half-applied.
   * An empty `input` clears the schedule. Returns the resulting active rows.
   */
  async syncAvailableProductSchedule(
    pId: string,
    idStore: string,
    input: Partial<AvailableProduct>[]
  ): Promise<AvailableProduct[]> {
    const model = models.AvailableProduct.schema(this.tenant)
    const sequelize = model.sequelize

    if (!sequelize) {
      throw new Error('Sequelize instance is not available for AvailableProduct')
    }

    const transaction = await sequelize.transaction()

    try {
      // Desired state keyed by weekday. The last entry for a day wins so the
      // reconciliation stays deterministic even with duplicated input.
      const desiredByDay = new Map<number, Partial<AvailableProduct>>()
      for (const item of input) {
        const day = Number(item?.dayAvailable)
        if (Number.isInteger(day) && day >= 0 && day <= 6) {
          desiredByDay.set(day, item)
        }
      }

      // Current active rows for this product/store.
      const currentRows = await model.findAll({
        where: {
          pId,
          idStore,
          state: StateProductAvailable.ACTIVE
        },
        transaction
      })

      const currentByDay = new Map<number, typeof currentRows[number]>()
      for (const row of currentRows) {
        currentByDay.set(Number(row.dayAvailable), row)
      }

      // DELETE: days that are no longer desired.
      const daysToRemove = [...currentByDay.keys()].filter(
        (day) => !desiredByDay.has(day)
      )
      if (daysToRemove.length > 0) {
        await model.destroy({
          where: {
            pId,
            idStore,
            dayAvailable: daysToRemove
          },
          transaction
        })
      }

      // UPSERT: create missing days, update the time range of existing ones.
      for (const [day, desired] of desiredByDay.entries()) {
        const existing = currentByDay.get(day)

        if (existing) {
          await existing.update(
            {
              startDate: desired.startDate ?? existing.startDate,
              endDate: desired.endDate ?? existing.endDate,
              state: StateProductAvailable.ACTIVE
            },
            { transaction }
          )
        } else {
          await model.create(
            {
              pId,
              idStore,
              dayAvailable: day,
              startDate: desired.startDate ?? '00:00',
              endDate: desired.endDate ?? '23:59',
              state: StateProductAvailable.ACTIVE
            },
            { transaction }
          )
        }
      }

      await transaction.commit()

      // Return the reconciled, ordered schedule.
      const result = await model.findAll({
        where: {
          pId,
          idStore,
          state: StateProductAvailable.ACTIVE
        },
        order: [
          ['dayAvailable', 'ASC'],
          ['startDate', 'ASC']
        ],
        raw: true
      })

      return result ?? []
    } catch (e) {
      await transaction.rollback()
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async createProductSold(_originalPid: string, _pCodeRef: string, product: Partial<Product>): Promise<Product | null> {
    console.log('🚀 ~ SequelizeProductRepository ~ createProductSold ~ product:', product)
    try {
      return null
    } catch (e) {
      console.log('🚀 ~ SequelizeProductRepository ~ createProductSold ~ e:', e)
      if (e instanceof Error) {
        throw new Error(`Failed to create ProductSold: ${e.message}`)
      }
      throw new Error(`Unexpected error: ${String(e)}`)
    }
  }

  async getAllProductSoldByPCodeRef(pCodeRef: string): Promise<Product[] | null> {
    try {
      const products = await this.fetchProducts(pCodeRef);
      const extras = await this.fetchExtras(pCodeRef, products.map(p => p.pId));

      const extrasGrouped = this.groupExtrasByProductId(extras);

      return this.mapProductsWithExtras(products, extrasGrouped)
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(`Failed to get ProductSold: ${e.message}`);
      }
      throw new Error(`Unexpected error: ${String(e)}`);
    }
  }

  /**
   * Vendidas por producto (concluidas − devoluciones COMPLETED). Las concluidas salen del rollup
   * por producto (sale-rollup.ts: franjas guardadas + sucias en vivo), sin recorrer el historial;
   * sin rollup (Postgres, comercio sin migrar) se usa `listMetricsSoldSql`, misma semántica.
   */
  private async soldUnits (ids: string[]): Promise<Array<{ pId: string, units: number | string | null }>> {
    const sequelize = models.Product.sequelize!
    const port = {
      query: async <R = Record<string, unknown>>(sql: string, params?: Record<string, unknown>): Promise<R[]> =>
        await sequelize.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} }) as R[],
      table: (name: string) => tenantTable(this.tenant, name)
    }
    const replacements = { concluded: LIST_METRICS_REPLACEMENTS.concluded, ids }
    if (!await hasSaleRollup(port, SALE_ROLLUP.product)) {
      return await port.query(listMetricsSoldSql(this.tenant, await this.salePartitions()), replacements)
    }
    const statusIds = (await port.query<{ idStatus: string }>(
      `SELECT "idStatus" FROM ${port.table(ORDER_STATUS_TYPE_MODEL)} WHERE "state" = :concluded`, replacements)).map(row => String(row.idStatus))
    const units = await rollupProductUnits(port, { productIds: ids, statusIds })
    // Solo la tabla de líneas de cada partición: 1 consulta al registro por partición en vez de 7
    // (1 M ventas, 8 trimestres: 69 → 14 sentencias por página). Bench: scripts/bench/product-sold-units.ts.
    const lineParts = await salePartitionSubset(port, await salePartitionKeys(port, { all: true }), ['line'])

    for (const row of await port.query<{ pId: string, units: number | string | null }>(listMetricsRefundedSql(this.tenant, lineParts), replacements)) {
      units.set(row.pId, (units.get(row.pId) ?? 0) + Number(row.units ?? 0))
    }

    return [...units].map(([pId, total]) => ({ pId, units: total }))
  }

  /** Proyecciones del historial ligero de ventas de este comercio (ADR-P10). */
  /** Every partition of the light sale history of this tenant (whole-history reads). */
  private async salePartitions (): Promise<SalePartitionTables[]> {
    const sequelize = models.Product.sequelize!
    const port = {
      query: async (sql: string, params?: Record<string, unknown>) =>
        await sequelize.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} }) as never[],
      table: (name: string) => tenantTable(this.tenant, name)
    }
    return await salePartitionTables(port, await salePartitionKeys(port, { all: true }))
  }

  private async saleViews(): Promise<SaleHistoryViews> {
    const sequelize = models.Product.sequelize!
    return saleHistoryViewsFor(removeTenantPrefix(this.tenant),
      (sql, params) => sequelize.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} }) as never,
      name => tenantTable(this.tenant, name))
  }

  /** Consultar productos vendidos */
  private async fetchProducts(pCodeRef: string): Promise<any[]> {
    const views = await this.saleViews()
    return models.Product.sequelize!.query(`SELECT * FROM ${views.sold} WHERE "pCodeRef" = :pCodeRef`,
      { type: QueryTypes.SELECT, replacements: { pCodeRef } })
  }

  /** Consultar extras vendidos de los productos obtenidos */
  private async fetchExtras(pCodeRef: string, pIds: string[]): Promise<any[]> {
    if (pIds.length === 0) return []
    const views = await this.saleViews()
    return models.Product.sequelize!.query(`SELECT * FROM ${views.extrasSold} WHERE "pCodeRef" = :pCodeRef AND "pId" IN (:pIds)`,
      { type: QueryTypes.SELECT, replacements: { pCodeRef, pIds } })
  }

  /** Agrupar extras por pId */
  private groupExtrasByProductId(extras: any[]) {
    return extras.reduce<Record<string, any[]>>((acc, extra) => {
      if (!acc[extra.pId]) acc[extra.pId] = [];
      acc[extra.pId].push({
        __typename: 'ExtProductFood',
        pId: extra.pId,
        exPid: extra.originalExPid,
        exState: extra.exState,
        extraName: extra.extraName,
        extraPrice: extra.extraPrice,
        quantity: 1,
        newExtraPrice: extra.extraPrice,
        createdAt: extra.createdAt,
        updatedAt: extra.updatedAt,
        state: null
      });
      return acc;
    }, {});
  }

  /** Unir productos con sus extras para formar el DTO final */
  private mapProductsWithExtras(products: any[], extrasGrouped: Record<string, any[]>) {
    return products.map(prod => ({
      pId: prod.pId,
      pName: prod.pName,
      editing: false,
      getOneTags: null,
      unitPrice: prod.ProPrice,
      manageStock: !!prod.manageStock,
      ProDescription: prod.ProDescription || "",
      ProImage: prod.ProImage,
      ProPrice: prod.ProPrice,
      stock: prod.ProQuantity || 1,
      ProQuantity: prod.ProQuantity,
      dataOptional: [], // lista de opcionales si las agregas después
      dataExtra: extrasGrouped[prod.pId] || []
    }));
  }

}
