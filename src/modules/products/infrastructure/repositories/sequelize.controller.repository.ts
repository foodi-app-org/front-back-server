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
  ProductListFilters
} from '../../domain/repositories/products.repository'
import { normalizeBarcode } from '../../domain/services/barcode.service'
import { parseSkuSequence } from '../../domain/services/sku.service'
import { planProductSearch } from '../../domain/services/product-search.service'
import { buildProductSearchWhere } from '../db/sequelize/product-search.where'
import { StateProductAvailable } from '../db/sequelize/models/sequelize-available-product.model'
import { type SaleHistoryViews, type SalePartitionTables, saleHistoryViewsFor, salePartitionKeys, salePartitionTables, unionPerPartition } from '../../../status_order/infrastructure/persistence/sale-history.views'
import { hasRollup as hasSaleRollup, rollupProductUnits, SALE_ROLLUP } from '../../../sales/infrastructure/persistence/sale-rollup'
import { ORDER_STATUS_TYPE_MODEL } from '../../../status_order_types/infrastructure/db/sequelize/models/sequelize-status_orders_types.model'
import { EXTRA_PRODUCT_MODEL } from '../../../product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra.model'
import { PRODUCT_OPTIONAL_EXTRA_MODEL } from '../../../product_optional_extra/infrastructure/db/sequelize/models/sequelize-product-optional-extra.model'
import {
  ALL_PRODUCT_LIST_METRICS,
  type ProductListMetrics,
  type ProductListMetricsSelection
} from '../../domain/repositories/products.repository'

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
export const listMetricsRefundedSql = (tenant: string, parts: readonly SalePartitionTables[]): string => {
  const t = (table: string) => tenantTable(tenant, table)
  return `
        SELECT "pId", SUM("units") AS "units"
        FROM (
          ${unionPerPartition(parts, p => `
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
          await models.StockHistory.schema(this.tenant).create({
            pId: String(created.get('pId')),
            delta: initialStock,
            type: 'RESTOCK',
            meta: JSON.stringify({ initial: true, reason: 'initial-stock' }),
            createdAt: new Date(),
            updatedAt: new Date()
          }, { transaction, returning: false })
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
      if (pId && taxAudit?.changes.length) {
        const createdAt = new Date()
        await sequelize.getQueryInterface().bulkInsert(
          { tableName: PRODUCT_TAX_CHANGES_TABLE, schema: this.tenant },
          taxAudit.changes.map(change => ({
            id: uuidv4(), pId, ...change, actorId: taxAudit.actorId, source: taxAudit.source, createdAt
          })),
          { transaction }
        )
      }
      return result
    })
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
    pState: number
  ): Promise<Product | null> {
    try {
      const productModel = models.Product.schema(this.tenant)

      // Buscar sin filtrar por pState.
      const product = await productModel.findOne({
        where: {
          pId
        }
      })

      if (!product) {
        return null
      }

      // Actualizar exclusivamente el estado.
      await product.update({
        pState: pState as StateProduct
      })

      return product.get({ plain: true }) as Product
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }

      throw new Error(String(e))
    }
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

  async getAll(
    idStore: string,
    pagination: { page: number; max: number } | undefined,
    search?: QueryProductFoodsAllArgs['search'],
    filters?: ProductListFilters
  ): Promise<ProductPagination> {
    try {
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
      const andClauses = [
        // Default: only active/positive-state products, unless a filter overrides pState. The unary `+`
        // keeps the planner off the (pState, pName) index for this range: through it a text search reads
        // the whole index plus each row (1 M bench: p95 88 ms vs 17 ms scanning the table).
        stateClause ?? sqlWhere(literal('+"pState"'), Op.gt, 0),
        ...(searchWhere ? [searchWhere] : [])
      ]

      const result = await this.genericService.getAll({
        searchFields: ['pName', 'pId'],
        pagination: pagination ?? { page: 1, max: 100 },
        idStore,
        ...(orderFields.length > 0 ? { orderFields } : {}),
        where: {
          ...(andClauses.length > 0 ? { [Op.and]: andClauses } : {}),
          // Fallback when the ORM has no connection to plan with: the generic substring search.
          ...(plan && !searchWhere ? { search: plan.term } : {}),
          ...filterWhere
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

  async update(id: string, data: Partial<Product>, taxAudit?: ProductTaxAudit): Promise<Product | null> {
    try {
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

  async createAvailableProduct(data: Partial<Product>): Promise<AvailableProduct | null> {
    try {
      const created = await models.AvailableProduct.schema(this.tenant).create({
        ...data
      })
      return created
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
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
    for (const row of await port.query<{ pId: string, units: number | string | null }>(listMetricsRefundedSql(this.tenant, await this.salePartitions()), replacements)) {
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
