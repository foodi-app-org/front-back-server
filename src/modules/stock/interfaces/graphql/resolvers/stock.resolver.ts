import { GraphQLError, GraphQLResolveInfo } from 'graphql'
import { loadStoreTimezoneSetting } from '@modules/app_configurations/infrastructure/store-timezone.reader'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { resolveStockStatus } from '@modules/products/domain/services/stock-status.service'
import { loadLowStockThreshold } from '@modules/products/infrastructure/low-stock-threshold.reader'
import { scheduleInventoryFlush } from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { collectFieldNodes } from '@shared/infrastructure/graphql/selection-set'
import { Transaction } from 'sequelize'

import { GraphQLContext } from '../../../../../shared/types/context'
import { getTenantName } from '../../../../../shared/utils/tenant.utils'
import {
  DashboardFilterError,
  normalizeDashboardFilter,
  RawDashboardFilterInput
} from '../../../../dashboard_commercial/application/filters.validator'
import { PubSubEventAdapter } from '../../../adapters/PubSubEventAdapter'
import { hydrateManagedUnits, type ManagedUnitsSelection } from '../../../infrastructure/repositories/managed-units-hydration'
import { SequelizeStockRepository } from '../../../infrastructure/repositories/sequelize.controller.repository'
import { availabilityOf, blockedOf } from '../../../infrastructure/reservations/availability.loader'
import { InventoryLedger } from '../../../infrastructure/reservations/inventory-ledger'
import {
 COST_REQUIRED_CODE, COST_REQUIRED_MESSAGE, wouldLoseCost
} from '../../../infrastructure/uncosted-entry.guard'
import { StockService } from '../../../service'

/**
 * GraphQL resolvers for the stock module.
 */
/** Partes de `getManagedUnitsInStock.data` que pidió el cliente (solo esas se hidratan). */
const managedUnitsSelection = (info?: GraphQLResolveInfo): ManagedUnitsSelection => {
  const none = { product: false, tags: false, ownerName: false, metrics: { sold: false, extras: false, availability: false } }

  if (!info?.fieldNodes) return none
  const dataSets = info.fieldNodes.flatMap(node => collectFieldNodes(node.selectionSet, info, 'data'))
  const productSets = dataSets.flatMap(set => collectFieldNodes(set, info, 'product'))
  const inProduct = (field: string) => productSets.some(set => collectFieldNodes(set, info, field).length > 0)

  return {
    product: productSets.length > 0,
    tags: inProduct('getOneTags'),
    ownerName: dataSets.some(set => collectFieldNodes(set, info, 'ownerName').length > 0),
    metrics: { sold: inProduct('totalSold'), extras: inProduct('extrasCount'), availability: inProduct('getAllAvailableProduct') }
  }
}

type ManagedUnitParent = { id?: string; kind?: string; stock?: number | null; product?: unknown; ownerName?: string | null }
/** Reservas en mesas de la unidad: una sola consulta por request (availabilityOf). */
const unitAvailability = (parent: ManagedUnitParent, context: GraphQLContext) =>
  availabilityOf(context, parent.kind === 'EXTRA' ? 'EXTRA' : 'PRODUCT', parent.id, { stock: parent.stock, manageStock: true })

export const stockResolvers = {
  ManagedUnit: {
    product: (parent: ManagedUnitParent) => parent.product ?? null,
    ownerName: (parent: ManagedUnitParent) => parent.ownerName ?? null,
    reservedStock: async (parent: ManagedUnitParent, _args: unknown, context: GraphQLContext) => (await unitAvailability(parent, context)).reserved,
    blockedStock: async (parent: ManagedUnitParent, _args: unknown, context: GraphQLContext) => blockedOf(context, parent.kind === 'EXTRA' ? 'EXTRA' : 'PRODUCT', parent.id),
    availableStock: async (parent: ManagedUnitParent, _args: unknown, context: GraphQLContext) => (await unitAvailability(parent, context)).available,
    shortageStock: async (parent: ManagedUnitParent, _args: unknown, context: GraphQLContext) => (await unitAvailability(parent, context)).shortage,
    /** Misma regla que ProductFood.stockStatus (mínimo propio o umbral de la tienda). */
    stockStatus: async (parent: { stock?: number | null, minStock?: number | null }, _args: unknown, context: GraphQLContext) =>
      resolveStockStatus({ manageStock: true, stock: parent.stock, minStock: parent.minStock }, await loadLowStockThreshold(context.restaurant ?? ''))
  },
  Query: {
    /**
     * Ranking of best-selling products based on outgoing (DECREMENT) stock movements.
     */
    getTopProductsMovements: async (
      _root: GraphQLResolveInfo,
      _args: Record<string, never>,
      context: GraphQLContext
    ) => {
      const repository = new SequelizeStockRepository(getTenantName(context?.restaurant ?? ''))

      return await repository.findTopProductsMovements()
    },

    /**
     * Total monetary value of completed sales.
     */
    totalSales: async (
      _root: GraphQLResolveInfo,
      _args: Record<string, never>,
      context: GraphQLContext
    ) => {
      const repository = new SequelizeStockRepository(getTenantName(context?.restaurant ?? ''))

      return await repository.findTotalSales()
    },

    /**
     * Number of completed orders.
     */
    getTotalSalesSold: async (
      _root: GraphQLResolveInfo,
      _args: Record<string, never>,
      context: GraphQLContext
    ) => {
      const repository = new SequelizeStockRepository(getTenantName(context?.restaurant ?? ''))

      return await repository.findTotalSalesSold()
    },

    /**
     * Total units sold (sum of outgoing DECREMENT stock).
     */
    getTotalProductsSold: async (
      _root: GraphQLResolveInfo,
      _args: Record<string, never>,
      context: GraphQLContext
    ) => {
      const repository = new SequelizeStockRepository(getTenantName(context?.restaurant ?? ''))

      return await repository.findTotalProductsSold()
    },

    /**
     * Total managed units currently in stock.
     */
    getTotalProductsInStock: async (
      _root: GraphQLResolveInfo,
      _args: Record<string, never>,
      context: GraphQLContext
    ) => {
      const repository = new SequelizeStockRepository(getTenantName(context?.restaurant ?? ''))

      return await repository.findTotalProductsInStock()
    },

    /**
     * Listado paginado (en backend) de unidades gestionadas en inventario:
     * productos + complementos con `manageStock = true` y `stock > 0`.
     * Devuelve `{ data, pagination }` con el mismo contrato de paginación que
     * `productFoodsAll`, de modo que el frontend lo consume igual que
     * `useProductsFood`.
     */
    getManagedUnitsInStock: async (
      _root: GraphQLResolveInfo,
      args: { page?: number | null; pageSize?: number | null; search?: string | null },
      context: GraphQLContext,
      info?: GraphQLResolveInfo
    ) => {
      const tenant = getTenantName(context?.restaurant ?? '')
      const repository = new SequelizeStockRepository(tenant)
      const result = await repository.findManagedUnitsInStock({
        page: Number(args?.page ?? 1),
        pageSize: Number(args?.pageSize ?? 50),
        search: args?.search ?? null
      })
      const selection = managedUnitsSelection(info)

      if (!selection.product && !selection.ownerName) return result

      // Solo la página ya paginada en la base: consultas por lote acotadas a sus ids.
      return { ...result, data: await hydrateManagedUnits(tenant, context?.restaurant ?? '', result.data, selection) }
    },

    /**
     * Daily aggregated IN/OUT/ADJUSTMENT movements. Accepts an optional
     * dashboard filter so the chart respects the selected period; without it,
     * the full history is returned (backward compatible).
     */
    getStockMovementsByDay: async (
      _root: GraphQLResolveInfo,
      args: { filter?: RawDashboardFilterInput | null },
      context: GraphQLContext
    ) => {
      const repository = new SequelizeStockRepository(getTenantName(context?.restaurant ?? ''))
      let range: { startAt: string; endAt: string } | undefined

      if (args?.filter) {
        try {
          // N6 (D8): el día del gráfico se corta en la zona del comercio, como el dashboard.
          const normalized = normalizeDashboardFilter(args.filter, await loadStoreTimezoneSetting(context?.restaurant ?? ''))

          range = { startAt: normalized.startAt, endAt: normalized.endAt }
        } catch (error) {
          if (error instanceof DashboardFilterError) {
            throw new GraphQLError(error.message, {
              extensions: { code: 'BAD_USER_INPUT', http: { status: 400 } }
            })
          }
          throw error
        }
      }

      return await repository.findStockMovementsByDay(range)
    },

    /**
     * Week-over-week outgoing stock comparison.
     */
    getStockMovementWeeklyComparison: async (
      _root: GraphQLResolveInfo,
      _args: Record<string, never>,
      context: GraphQLContext
    ) => {
      const repository = new SequelizeStockRepository(getTenantName(context?.restaurant ?? ''))

      return await repository.findStockMovementWeeklyComparison()
    }
  },
  Mutation: {
    /**
     * Enables/disables inventory control for a MAIN product (`product_models`).
     * Migrated from the legacy (unloaded) `src/api` resolver so it is exposed
     * by the active modular schema. Extras keep their own edit flow.
     */
    updateManageStock: async (
      _root: GraphQLResolveInfo,
      args: { input?: { pId?: string; manageStock?: boolean } | null },
      context: GraphQLContext
    ) => {
      const pId = args?.input?.pId
      const manageStock = args?.input?.manageStock

      if (!pId) {
        return { success: false, message: 'pId is required', data: null }
      }
      // Sin el dato no se adivina: tomarlo como «apagar» vaciaría la existencia.
      if (typeof manageStock !== 'boolean') {
        return { success: false, message: 'Indica si quieres activar o apagar el control de inventario.', data: null }
      }
      try {
        const repository = new SequelizeStockRepository(getTenantName(context?.restaurant ?? ''))
        const data = await repository.updateProductManageStock(pId, manageStock, context?.User?.id ?? null)

        if (!data) {
          return { success: false, message: 'Producto no encontrado', data: null }
        }
        // Committed: every device sees the new on hand / committed / available.
        scheduleInventoryFlush(context?.restaurant ?? '')

        return {
          success: true,
          message: manageStock ? 'Manejo de stock habilitado' : 'Manejo de stock deshabilitado',
          data
        }
      } catch (error) {
        return {
          success: false,
          message: error instanceof Error ? error.message : 'Error al actualizar el stock',
          data: null
        }
      }
    },

    /**
     * Raises a MAIN product's stock to a target quantity, registering ONLY the
     * positive difference as an inventory ENTRY (RESTOCK) in the kardex. Mirrors
     * the product-extra edit rule: you can increase/replenish stock but never
     * lower it from here (lowering goes through sales or an inventory
     * adjustment). Reuses the shared StockService.restock so the physical stock
     * and stock_history stay consistent with a single movement (no double
     * counting). Returns an error (`success: false`) when the target is not
     * greater than the current stock, so lowering/no-op attempts are rejected
     * and surfaced in the UI instead of silently succeeding.
     */
    restockProduct: async (
      _root: GraphQLResolveInfo,
      args: { input?: { pId?: string; stock?: number; expectedStock?: number | null } | null },
      context: GraphQLContext
    ) => {
      const pId = args?.input?.pId
      const target = Number(args?.input?.stock)

      if (!pId) {
        return { success: false, message: 'pId is required', data: null }
      }
      if (!Number.isSafeInteger(target) || target < 0) {
        return { success: false, message: 'stock objetivo inválido', data: null }
      }
      try {
        const tenant = getTenantName(context?.restaurant ?? '')
        const repository = new SequelizeStockRepository(tenant)
        const storeId = context?.restaurant ?? ''
        const publisher = context.pubsub ? PubSubEventAdapter(context.pubsub) : undefined
        // RT-05-02: leer, calcular el delta y escribir en UNA transacción con la fila bloqueada
        // (mismo precedente que updateProductManageStock: InventoryLedger.lock). Sin ella, dos entradas
        // simultáneas al mismo objetivo escribían dos RESTOCK y el stock quedaba ≠ Σ delta.
        const outcome = await models.Product.sequelize!.transaction(async (transaction: Transaction) => {
          await new InventoryLedger(new SequelizeCashRepository(storeId).bind(transaction), storeId).lock([{ unitType: 'PRODUCT', unitId: pId }])
          const row = await repository.findByIdForUpdate(pId, transaction)

          if (!row) {
            return { success: false, message: 'Producto no encontrado', data: null }
          }
          if (!row.manageStock) {
            return { success: false, message: 'El producto no gestiona stock', data: null }
          }

          const current = Number(row.stock ?? 0)
          // El objetivo es absoluto: si se vendió desde que se leyó, entrarían unidades de más.
          const expected = args?.input?.expectedStock

          if (expected !== null && expected !== undefined && Number(expected) !== current) {
            return {
              success: false,
              code: 'INVENTORY_STOCK_CHANGED',
              message: `La existencia cambió: ahora hay ${current}. Revisa la cantidad y confirma de nuevo.`,
              data: { pId, manageStock: true, stock: current, previousStock: Number(row.previousStock ?? 0) }
            }
          }
          const delta = target - current

          if (delta < 0) {
            // Lowering stock is not allowed from this flow: report it as an error
            // so the UI surfaces it (reductions go through sales or an inventory
            // adjustment, never this entry/restock flow).
            return {
              success: false,
              message: `No se puede bajar el stock. El stock actual es ${current} y solo se permite registrar entradas (subir el stock).`,
              data: { pId, manageStock: true, stock: current, previousStock: Number(row.previousStock ?? 0) }
            }
          }
          if (delta === 0) {
            // No-op: the target equals the current stock, nothing to register.
            return {
              success: false,
              message: 'El stock no cambió. Indica una cantidad mayor al stock actual para registrar una entrada.',
              data: { pId, manageStock: true, stock: current, previousStock: Number(row.previousStock ?? 0) }
            }
          }

          // Un producto con costo conocido no recibe unidades sin costo: perdería su promedio y su ganancia.
          if (await wouldLoseCost(transaction, storeId, { unitType: 'PRODUCT', unitId: pId }, current)) {
            return {
              success: false,
              code: COST_REQUIRED_CODE,
              message: COST_REQUIRED_MESSAGE,
              data: { pId, manageStock: true, stock: current, previousStock: Number(row.previousStock ?? 0) }
            }
          }

          const stockService = new StockService({ repository, publisher })
          // restock adds exactly `delta` and writes a single RESTOCK row.
          const result = await stockService.restock(pId, delta, transaction, { actorId: context?.User?.id ?? null })

          return { restocked: true as const, result, current, delta }
        })

        if (outcome.restocked !== true) return outcome
        const { result, current, delta } = outcome

        // More units on hand: tell every device what is available now.
        scheduleInventoryFlush(context?.restaurant ?? '')

        return {
          success: true,
          message: `Entrada de inventario registrada (+${delta})`,
          data: { pId, manageStock: true, stock: result.remaining, previousStock: current }
        }
      } catch (error) {
        return {
          success: false,
          message: error instanceof Error ? error.message : 'Error al reponer el stock',
          data: null
        }
      }
    }
  }
}
