import { rollupGrandTotals } from '../../../sales/infrastructure/persistence/sale-rollup'
import { hasKardexRollup, KARDEX_ROLLUP } from '../persistence/kardex-rollup'
import { hasSaleTotals, readSaleTotalsWhere, type SaleStatusTotals } from '../../../sales/infrastructure/persistence/sale-totals'

import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { InventoryLedger } from '../reservations/inventory-ledger'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'
import { enqueueAvailabilityChange, reservedQuantity } from '../reservations/reservation-sql'
import { QueryTypes, Transaction } from 'sequelize'
import { LogWarning } from '@shared/utils/logger.utils'
import { type StockSourceDocument } from '../../domain/types'
import { sequelizeStockHistoryProbe, stockHistorySourceRow } from '../stock-history-source'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { StockMovement } from '../../domain/entities/stock.entity'
import { IStockMovementRepository, TopProductMovement } from '../../domain/repositories/stock.repository'
import { PRODUCT_MODEL } from '@modules/products/infrastructure/db/sequelize/models/sequelize-product.model'
import { ownerProductActiveSql } from '@modules/product_extra/infrastructure/owner-product-active.sql'
import { EXTRA_PRODUCT_MODEL } from '@modules/product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra.model'
import { STOCK_HISTORY_MODEL } from '@modules/stock/infrastructure/db/sequelize/models/sequelize-stock-history.model'
import { ORDER_STATUS_TYPE_MODEL } from '@modules/status_order_types/infrastructure/db/sequelize/models/sequelize-status_orders_types.model'
import { ManagedUnitsInStockResult, ProductStockRow } from '@modules/stock/domain/types'
import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'
import { toStoredUtcFormat } from '@shared/utils/period-range.utils'
import { GetWeeklyStockMovementUseCase } from '../../application/use-cases/get-weekly-stock-movement.usecase'
import { SequelizeWeeklyStockRepository } from './sequelize-weekly-stock.repository'
import {
  StockMovementSummary,
  TotalSalesResult,
  WeeklyStockChange
} from '../../domain/repositories/stock.repository'

/**
 * Normalizes an ISO UTC bound into the DB-stored text format, or returns null
 * when the value is missing/invalid so callers can skip the date filter.
 *
 * @param value - ISO UTC string (or null/undefined).
 * @returns Stored-format UTC string, or null.
 */
const normalizeStoredUtc = (value?: string | null): string | null => {
  if (typeof value !== 'string' || value.trim() === '') return null
  return toStoredUtcFormat(value)
}

// Negative-delta DECREMENT rows in `stock_history` represent outgoing stock (sales).
const STOCK_HISTORY_DECREMENT = 'DECREMENT'
// The real order state lives in `orders_statuses.idStatus` (UUID -> order_status_types),
// NOT in `pSState` (only an ACTIVE/INACTIVE flag). A completed sale has state = 4.
const ORDER_STATE_CONCLUDED = 4

export class SequelizeStockRepository implements IStockMovementRepository {
  private readonly tenant: string

  constructor(tenant?: string) {
    this.tenant = tenant ?? MigrationFolder.Public
  }

  /**
   * Enables/disables inventory control (`manageStock`) for a MAIN product.
   *
   * - Enabling: keeps the current stock (restoring `previousStock` if the
   *   current is empty), so the product re-enters inventory with its last
   *   known quantity.
   * - Disabling: snapshots the current stock into `previousStock` and zeroes
   *   `stock`, so the product stops counting as managed inventory without
   *   losing the value to restore later.
   *
   * Operates on `product_models` (main products). Extras use their own edit
   * flow (editExtraProductFoods). Returns the updated row or null when missing.
   */
  updateProductManageStock = async (
    pId: string,
    manageStock: boolean
  ): Promise<{ pId: string; manageStock: boolean; stock: number; previousStock: number } | null> => {
    const ProductModel = models.Product.schema(this.tenant)
    // Read-modify-write under a row lock: without it a sale decrementing stock
    // between the read and the write is silently overwritten.
    const product: any = await models.Product.sequelize!.transaction(async (transaction: Transaction) => {
      const row: any = await ProductModel.findOne({ where: { pId }, transaction, lock: transaction.LOCK.UPDATE })
      if (!row) return null

      const currentStock = Number(row.get('stock') ?? 0)
      const prevStock = Number(row.get('previousStock') ?? 0)
      const wasManaged = Boolean(row.get('manageStock'))
      // RT-05-01: repetir el estado actual es un no-op. Re-"activar" un producto gestionado y agotado
      // restauraba previousStock (stock antes del último movimiento) como unidades fantasma, y
      // re-"desactivar" pisaba con 0 el stock guardado al desactivar.
      if (wasManaged === manageStock) return row

      const patch = manageStock
        ? { manageStock: true, stock: currentStock || prevStock || 0 }
        : { manageStock: false, stock: 0, previousStock: currentStock }

      await row.update(patch, { transaction })

      // Kardex: the toggle moves units in or out of managed inventory. Only
      // RESTOCK rows feed refund reconciliation, so ADJUST is safe here and
      // shows up as "Ajuste" in the stock chart and reports.
      const delta = Number(patch.stock) - currentStock
      if (wasManaged !== manageStock || delta !== 0) {
        await this.createStockHistory({
          pId,
          delta,
          type: 'ADJUST',
          meta: {
            reason: manageStock ? 'manage-stock-enabled' : 'manage-stock-disabled',
            previous: currentStock,
            target: Number(patch.stock)
          }
        }, transaction)
      }
      // Reservations follow the switch: enabling commits units already ordered in open
      // tabs, disabling releases them (same transaction, outbox included).
      if (wasManaged !== manageStock) {
        const port = new SequelizeCashRepository(removeTenantPrefix(this.tenant)).bind(transaction)
        await new InventoryLedger(port, removeTenantPrefix(this.tenant)).syncManagement({ unitType: 'PRODUCT', unitId: pId }, manageStock)
      }
      return row
    })
    if (!product) return null

    return {
      pId: String(product.get('pId')),
      manageStock: Boolean(product.get('manageStock')),
      stock: Number(product.get('stock') ?? 0),
      previousStock: Number(product.get('previousStock') ?? 0)
    }
  }

  async create(data: Omit<StockMovement, 'createdAt' | 'updatedAt'>): Promise<StockMovement | null> {
    try {
      const created = await models.StockMovement.create({
        ...data,
        createdAt: new Date(),
        updatedAt: new Date()
      })
      return created as StockMovement
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }
  startTransaction = async (): Promise<Transaction> => {
    // models.Product.sequelize should exist
    if (!models.Product.sequelize) {
      throw new Error('Sequelize instance is not available')
    }
    return await models.Product.sequelize.transaction()
  }

  findByIdForUpdate = async (pId: string, transaction?: Transaction): Promise<ProductStockRow | null> => {
    const options: any = {
      where: { pId },
      attributes: ['pId', 'stock', 'manageStock', 'previousStock', 'ProQuantity'],
      transaction
    }
    if (transaction) options.lock = transaction.LOCK.UPDATE
    const row = await models.Product.schema(this.tenant).findOne(options)
    if (!row) return null
    return row.get({ plain: true }) as ProductStockRow
  }

  reservedQuantity = async (pId: string, transaction?: Transaction): Promise<number> =>
    reservedQuantity(this.tenant, 'PRODUCT', pId, transaction)

  recordAvailabilityChange = async (pId: string, idStore?: string, transaction?: Transaction): Promise<void> =>
    enqueueAvailabilityChange(this.tenant, idStore ?? removeTenantPrefix(this.tenant), 'PRODUCT', pId, transaction)

  updateStock = async (pId: string, newStock: number, previousStock: number, transaction?: Transaction): Promise<void> => {
    const updateOptions: any = { where: { pId }, transaction }
    await models.Product.schema(this.tenant).update({ stock: newStock, previousStock }, updateOptions)
  }

  createStockHistory = async (
    payload: { pId: string; delta: number; type: 'RESERVE' | 'RELEASE' | 'DECREMENT' | 'RESTOCK' | 'ADJUST'; meta?: Record<string, unknown>; source?: StockSourceDocument | null },
    transaction?: Transaction
  ): Promise<void> => {
    const historyData = {
      id: undefined,
      pId: payload.pId,
      delta: payload.delta,
      type: payload.type,
      meta: JSON.stringify(payload.meta ?? {}),
      // 2.4: documento de origen (venta o devolución). Las columnas solo se nombran si hay documento y el
      // `stock_history` del comercio las tiene (migración 20261201172100); si faltan, el movimiento se registra
      // sin origen y la operación no falla (mismo criterio que el reintegro de la devolución).
      ...await stockHistorySourceRow(sequelizeStockHistoryProbe(connect(), this.tenant, transaction), payload.source),
      createdAt: new Date(),
      updatedAt: new Date()
    }
    await models.StockHistory.schema(this.tenant).create(historyData, { transaction, returning: false })
  }

  getStock = async (pId: string): Promise<number | null> => {
    const row = await models.Product.schema(this.tenant).findOne({
      where: { pId },
      attributes: ['stock']
    })
    if (!row) return null
    return Number(row.get('stock'))
  }

  findTopProductsMovements = async (limit = 10): Promise<TopProductMovement[]> => {
    const sequelize = models.Product.sequelize
    if (!sequelize) {
      throw new Error('Sequelize instance is not available')
    }

    // Sales consumption is recorded in `stock_history` as negative-delta
    // DECREMENT rows (the modular sales flow never writes to `stock_movements`),
    // so the ranking must read from `stock_history` to reflect real sales.
    // Unified ranking of products and extras. Extra movements live in the same
    // stock_history table (pId = exPid), so both sources are UNIONed to reflect
    // real product + extra consumption.
    const query = `
      SELECT "productName", "totalMovements", "idProduct"
      FROM (
        SELECT
          p."pName" AS "productName",
          COALESCE(SUM(-h."delta"), 0) AS "totalMovements",
          p."pId" AS "idProduct"
        FROM "${this.tenant}.${PRODUCT_MODEL}" p
        INNER JOIN "${this.tenant}.${STOCK_HISTORY_MODEL}" h
          ON p."pId" = h."pId"
          AND h."type" = :decrementType
        GROUP BY p."pId", p."pName"
        HAVING SUM(-h."delta") > 0

        UNION ALL

        SELECT
          e."extraName" AS "productName",
          COALESCE(SUM(-h."delta"), 0) AS "totalMovements",
          e."exPid" AS "idProduct"
        FROM "${this.tenant}.${EXTRA_PRODUCT_MODEL}" e
        INNER JOIN "${this.tenant}.${STOCK_HISTORY_MODEL}" h
          ON e."exPid" = h."pId"
          AND h."type" = :decrementType
        GROUP BY e."exPid", e."extraName"
        HAVING SUM(-h."delta") > 0
      ) AS ranked
      ORDER BY "totalMovements" DESC
      LIMIT :limit;
    `

    // With the kardex rollup (SQLite, kept by triggers) the ranking reads one row per unit and slot
    // instead of every movement. Its "sales" measure is Σ|delta| of DECREMENT/RESERVE rows, the same
    // classification as describeStockMovement; DECREMENT rows always carry a negative delta and no flow
    // writes RESERVE, so it equals Σ(-delta) of DECREMENT below.
    const port = this.salePort()
    const rollup = await hasKardexRollup(port) ? port.table(KARDEX_ROLLUP) : null
    const rows = await sequelize.query<{ productName: string; totalMovements: number | string; idProduct: string | null }>(
      rollup ? `
      SELECT "productName", "totalMovements", "idProduct"
      FROM (
        SELECT p."pName" AS "productName", SUM(k."sales") AS "totalMovements", p."pId" AS "idProduct"
        FROM "${this.tenant}.${PRODUCT_MODEL}" p
        INNER JOIN ${rollup} k ON k."pId" = p."pId"
        GROUP BY p."pId", p."pName"
        HAVING SUM(k."sales") > 0
        UNION ALL
        SELECT e."extraName" AS "productName", SUM(k."sales") AS "totalMovements", e."exPid" AS "idProduct"
        FROM "${this.tenant}.${EXTRA_PRODUCT_MODEL}" e
        INNER JOIN ${rollup} k ON k."pId" = e."exPid"
        GROUP BY e."exPid", e."extraName"
        HAVING SUM(k."sales") > 0
      ) AS ranked
      ORDER BY "totalMovements" DESC
      LIMIT :limit;` : query,
      {
        type: QueryTypes.SELECT,
        replacements: { decrementType: STOCK_HISTORY_DECREMENT, limit }
      }
    )

    return rows.map((row) => ({
      productName: row.productName,
      totalMovements: Number(row.totalMovements ?? 0),
      idProduct: row.idProduct ?? null
    }))
  }

  /** Query port over this tenant's tables, for the sale-history partition helpers. */
  private salePort () {
    const sequelize = models.Product.sequelize!
    return {
      query: async (sql: string, params?: Record<string, unknown>) =>
        await sequelize.query(sql, { type: QueryTypes.SELECT, replacements: params ?? {} }) as never[],
      table: (name: string) => `"${this.tenant}.${name}"`
    }
  }

  private async concludedStatusIds (): Promise<string[]> {
    return (await this.salePort().query(
      `SELECT "idStatus" FROM "${this.tenant}.${ORDER_STATUS_TYPE_MODEL}" WHERE "state" = :concluded`,
      { concluded: ORDER_STATE_CONCLUDED }
    ) as Array<{ idStatus: string }>).map(row => row.idStatus)
  }

  /**
   * All-time totals of the concluded sales (state = concluded), in integer minor units.
   * SQLite: the transactional counters (sale-totals.ts) joined with the concluded statuses in one
   * read-only statement: a handful of primary-key rows whatever the history size, no recalculation
   * and no write. Postgres (or a tenant not yet migrated): the same figures computed live.
   * gross = totalProductsPrice (before the global discount), discount = discountAmount,
   * net = netTotal − completed refunds.
   */
  private async concludedTotals (): Promise<SaleStatusTotals[]> {
    const port = this.salePort()
    const concluded = { concluded: ORDER_STATE_CONCLUDED }
    const statuses = `SELECT "idStatus" FROM "${this.tenant}.${ORDER_STATUS_TYPE_MODEL}" WHERE "state" = :concluded`
    if (models.Product.sequelize?.getDialect() === 'sqlite' && await hasSaleTotals(port)) {
      return await readSaleTotalsWhere(port, `"idStatus" IN (${statuses})`, concluded)
    }
    const totals = await rollupGrandTotals(port, await this.concludedStatusIds())
    const refunds = await port.query(
      `SELECT x."idStatus" AS "idStatus", COALESCE(SUM(r."amountMinor"), 0) AS "refundedMinor"
        FROM "${this.tenant}.sale_refunds" r JOIN "${this.tenant}.sale_index" x ON x."saleId" = r."saleId"
        WHERE r."status" = 'COMPLETED' AND x."idStatus" IN (${statuses}) GROUP BY x."idStatus"`, concluded) as Array<{ idStatus: string, refundedMinor: number | string }>
    const refunded = new Map(refunds.map(row => [row.idStatus, BigInt(String(row.refundedMinor))]))
    return totals.map(row => ({
      idStatus: row.idStatus,
      sales: row.sales,
      grossMinor: row.grossMinor,
      discountMinor: row.discountRawMinor,
      netMinor: row.headerNetMinor,
      refundedMinor: refunded.get(row.idStatus) ?? 0n
    }))
  }

  findTotalSales = async (): Promise<TotalSalesResult> => {
    try {
      const totals = await this.concludedTotals()
      const sum = (key: 'grossMinor' | 'discountMinor' | 'netMinor' | 'refundedMinor'): bigint => totals.reduce((acc, row) => acc + row[key], 0n)
      const major = (minor: bigint): number => Number(minor) / 100
      const refunded = sum('refundedMinor')

      return {
        success: true,
        message: 'Total sales calculated successfully',
        totalSales: major(sum('grossMinor')),
        totalDiscount: major(sum('discountMinor')),
        totalRefunds: major(refunded),
        netTotal: major(sum('netMinor') - refunded)
      }
    } catch (error) {
      LogWarning(`[sale-totals] ${this.tenant}: ${error instanceof Error ? error.message : String(error)}`)
      return {
        success: false,
        message: 'An error occurred while calculating total sales.',
        totalSales: null
      }
    }
  }

  findTotalSalesSold = async (): Promise<number> => {
    return (await this.concludedTotals()).reduce((acc, row) => acc + row.sales, 0)
  }

  /**
   * Units sold, net: units of the concluded sales minus the units of their completed refunds
   * (a cancellation goes through a refund, so it is subtracted too). Same rule as the "Vendidas"
   * column of the product list. The units come from the sale rollup (a counter per status kept
   * by the sale_index triggers, dirty slots corrected live): a few rows, not the whole history.
   * The refunds are read from sale_refunds/sale_refund_items (rows only for actual refunds).
   */
  findTotalProductsSold = async (): Promise<number> => {
    const port = this.salePort()
    const statusIds = await this.concludedStatusIds()
    if (!statusIds.length) return 0
    const sold = (await rollupGrandTotals(port, statusIds)).reduce((acc, row) => acc + row.units, 0)
    // Plain SQL: aggregate over a join with the global sale index (no Sequelize association for it).
    const refunded = await port.query(
      `SELECT COALESCE(SUM(ri."quantity"), 0) AS "units"
        FROM "${this.tenant}.sale_refunds" r
        INNER JOIN "${this.tenant}.sale_refund_items" ri ON ri."refundId" = r."id"
        INNER JOIN "${this.tenant}.sale_index" x ON x."saleId" = r."saleId"
        WHERE r."status" = 'COMPLETED' AND x."idStatus" IN (:statusIds)`, { statusIds }) as Array<{ units: number | string | null }>

    return Math.max(0, sold - Number(refunded[0]?.units ?? 0))
  }

  findTotalProductsInStock = async (): Promise<number> => {
    const sequelize = models.Product.sequelize
    if (!sequelize) throw new Error('Sequelize instance is not available')

    // Managed units in stock across products + extras.
    const rows = await sequelize.query<{ totalProductsInStock: number | string | null }>(
      `
      SELECT
        (
          SELECT COALESCE(SUM("stock"), 0)
          FROM "${this.tenant}.${PRODUCT_MODEL}"
          WHERE "stock" > 0 AND "manageStock" = true AND "pState" = 1
        ) + (
          SELECT COALESCE(SUM("stock"), 0)
          FROM "${this.tenant}.${EXTRA_PRODUCT_MODEL}"
          WHERE "stock" > 0 AND "manageStock" = true AND "exState" = 1
            AND ${ownerProductActiveSql(`"${this.tenant}.${PRODUCT_MODEL}"`)}
        ) AS "totalProductsInStock";
      `,
      { type: QueryTypes.SELECT }
    )

    return Number(rows[0]?.totalProductsInStock ?? 0)
  }

  /**
   * Listado paginado de unidades gestionadas en inventario (productos +
   * complementos) con `manageStock = true` y `stock > 0`.
   *
   * La paginación se aplica EN LA BASE DE DATOS sobre el conjunto combinado
   * (UNION ALL) usando LIMIT/OFFSET, y el total se obtiene con un COUNT sobre
   * el mismo UNION. Así el endpoint escala sin traer todo el catálogo al
   * cliente (equivalente al patrón de `productFoodsAll`). El orden es estable
   * (por tipo y luego nombre) para que la paginación sea determinista.
   */
  findManagedUnitsInStock = async (
    { page, pageSize, search = null }: { page: number; pageSize: number; search?: string | null }
  ): Promise<ManagedUnitsInStockResult> => {
    const sequelize = models.Product.sequelize
    if (!sequelize) throw new Error('Sequelize instance is not available')

    // Saneado de parámetros: página >= 1, tamaño en rango razonable.
    const safePageSize = Math.min(Math.max(1, Math.trunc(Number(pageSize) || 50)), 200)
    const safePage = Math.max(1, Math.trunc(Number(page) || 1))
    const offset = (safePage - 1) * safePageSize

    const hasSearch = typeof search === 'string' && search.trim() !== ''
    const searchTerm = hasSearch ? `%${search.trim().toLowerCase()}%` : null

    // UNION ALL normalizado: ambas fuentes exponen las mismas columnas
    // (id, kind, name, stock, price, active). El filtro de búsqueda opcional se
    // aplica por nombre en cada rama. Los parámetros se pasan por `replacements`
    // (consulta parametrizada) para evitar inyección SQL.
    const productSearch = hasSearch ? 'AND LOWER("pName") LIKE :searchTerm' : ''
    const extraSearch = hasSearch ? 'AND LOWER("extraName") LIKE :searchTerm' : ''

    const unionSql = `
      SELECT "pId" AS "id", 'PRODUCT' AS "kind", "pName" AS "name",
             "stock" AS "stock", "ProPrice" AS "price", COALESCE("minStock", 0) AS "minStock",
             (CASE WHEN "pState" = 1 THEN true ELSE false END) AS "active",
             "pName" AS "sortName"
      FROM "${this.tenant}.${PRODUCT_MODEL}"
      WHERE "stock" > 0 AND "manageStock" = true AND "pState" = 1 ${productSearch}
      UNION ALL
      SELECT "exPid" AS "id", 'EXTRA' AS "kind", "extraName" AS "name",
             "stock" AS "stock", "extraPrice" AS "price", 0 AS "minStock",
             (CASE WHEN "exState" = 1 THEN true ELSE false END) AS "active",
             "extraName" AS "sortName"
      FROM "${this.tenant}.${EXTRA_PRODUCT_MODEL}"
      WHERE "stock" > 0 AND "manageStock" = true AND "exState" = 1
        AND ${ownerProductActiveSql(`"${this.tenant}.${PRODUCT_MODEL}"`)} ${extraSearch}
    `

    const [countRows, dataRows] = await Promise.all([
      sequelize.query<{ totalRecords: number | string | null }>(
        `SELECT COUNT(*) AS "totalRecords" FROM (${unionSql}) AS "managed_units"`,
        { type: QueryTypes.SELECT, replacements: { searchTerm } }
      ),
      sequelize.query<{
        id: string
        kind: 'PRODUCT' | 'EXTRA'
        name: string | null
        stock: number | string | null
        price: number | string | null
        active: boolean | number | null
      }>(
        `SELECT "id", "kind", "name", "stock", "price", "minStock", "active"
         FROM (${unionSql}) AS "managed_units"
         ORDER BY "kind" ASC, "sortName" ASC
         LIMIT :limit OFFSET :offset`,
        { type: QueryTypes.SELECT, replacements: { searchTerm, limit: safePageSize, offset } }
      )
    ])

    const totalRecords = Number(countRows[0]?.totalRecords ?? 0)
    const totalPages = Math.max(1, Math.ceil(totalRecords / safePageSize))

    const data = dataRows.map((row) => ({
      id: String(row.id ?? ''),
      kind: row.kind,
      name: row.name ?? (row.kind === 'PRODUCT' ? 'Producto sin nombre' : 'Complemento sin nombre'),
      stock: Number(row.stock ?? 0),
      price: Number(row.price ?? 0),
      minStock: Number((row as { minStock?: number | string | null }).minStock ?? 0),
      active: Boolean(row.active)
    }))

    return {
      success: true,
      message: 'Managed units in stock retrieved successfully',
      data,
      pagination: { totalRecords, totalPages, currentPage: safePage }
    }
  }

  findStockMovementsByDay = async (
    range?: { startAt?: string | null; endAt?: string | null }
  ): Promise<StockMovementSummary[]> => {
    const sequelize = models.Product.sequelize
    if (!sequelize) throw new Error('Sequelize instance is not available')

    // Optional half-open date filter [startAt, endAt). Bounds are normalized to
    // the DB's stored UTC text shape so lexicographic comparison on the text
    // `createdAt` column is correct across SQLite (dev) and PostgreSQL (prod).
    const startAt = normalizeStoredUtc(range?.startAt)
    const endAt = normalizeStoredUtc(range?.endAt)
    const dateFilter = startAt && endAt
      ? 'AND h."createdAt" >= :startAt AND h."createdAt" < :endAt'
      : ''

    // Daily IN/OUT/ADJUSTMENT totals derived from `stock_history`.
    // Direction model used by the chart (IN / OUT / ADJUST):
    //  - IN  = RESTOCK (entries/replenishment) + RELEASE (stock returned by a
    //          reversal). Both add physical stock back, so both are inbound.
    //  - OUT = DECREMENT (confirmed sale/consumption). RESERVE is a temporary
    //          hold that later becomes a DECREMENT, so it is intentionally NOT
    //          counted here to avoid double counting outbound movement.
    //  - ADJUST = manual physical/administrative corrections.
    const rows = await sequelize.query<{ date: string; total_in: number | string; total_out: number | string; total_adjustment: number | string }>(
      `
      SELECT
        DATE(h."createdAt") AS "date",
        COALESCE(SUM(CASE WHEN h."type" IN ('RESTOCK', 'RELEASE') THEN h."delta" ELSE 0 END), 0) AS "total_in",
        COALESCE(SUM(CASE WHEN h."type" = :decrementType THEN -h."delta" ELSE 0 END), 0) AS "total_out",
        COALESCE(SUM(CASE WHEN h."type" = 'ADJUST' THEN h."delta" ELSE 0 END), 0) AS "total_adjustment"
      FROM "${this.tenant}.${STOCK_HISTORY_MODEL}" h
      WHERE 1 = 1 ${dateFilter}
      GROUP BY "date"
      ORDER BY "date" ASC;
      `,
      {
        type: QueryTypes.SELECT,
        replacements: {
          decrementType: STOCK_HISTORY_DECREMENT,
          ...(startAt && endAt ? { startAt, endAt } : {})
        }
      }
    )

    return rows.map((row) => ({
      date: row.date,
      total_in: Number(row.total_in ?? 0),
      total_out: Number(row.total_out ?? 0),
      total_adjustment: Number(row.total_adjustment ?? 0)
    }))
  }

  /** Compatibility facade: the application use case owns calendar and comparison rules. */
  findStockMovementWeeklyComparison = async (): Promise<WeeklyStockChange[]> => {
    const sequelize = models.Product.sequelize
    if (!sequelize) throw new Error('Sequelize instance is not available')

    const repository = new SequelizeWeeklyStockRepository(sequelize, this.tenant)
    return new GetWeeklyStockMovementUseCase(repository).execute()
  }
}
