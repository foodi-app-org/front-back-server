import { CatalogImagesServiceFactory } from '../../../../catalog_images/main/catalog-images.factory'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { InventoryLedger } from '@modules/stock/infrastructure/reservations/inventory-ledger'
import { publishInventoryRemoval, scheduleInventoryFlush } from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'
import { GraphQLResolveInfo } from 'graphql'

import { GraphQLContext } from '../../../../../shared/types/context'
import { ExtraStockServicesTenantFactory } from '../../../infrastructure/inventory/extra-stock.factory'
import { productExtraSchema } from '../../../infrastructure/validators/product-extra.validator'
import { ProductExtraServicesTenantFactory } from '../../../main/factories/product-extra-services.factory'
import { ContextValidator } from '@shared/utils/context-validator'

type CreateStatusTypeOrderInput = {
  extraPrice: number,
  exState: number,
  extraName: string,
  pId: string,
  manageStock?: boolean,
  stock?: number
}

export const productExtraResolvers = {
  Query: {
    ExtProductFoodsAll: async (_: GraphQLResolveInfo, args: { pId: string }, context: GraphQLContext) => {
      const { pId } = args ?? {
        pId: ''
      }
      try {
        const services = ProductExtraServicesTenantFactory(context.restaurant ?? '')
        const result = await services.getAllByProductId.execute(pId)
        const { data } = result ?? {
          data: null
        }
        return data
      } catch (err) {
        console.error(err)
        return null
      }
    },
    /** Complementos eliminados de un producto (borrado lógico). Se restauran con `deleteExtraProduct(id, state: 0)`. */
    ExtProductFoodsDeleted: async (_: GraphQLResolveInfo, args: { pId: string }, context: GraphQLContext) => {
      try {
        const services = ProductExtraServicesTenantFactory(context.restaurant ?? '')
        const result = await services.getDeletedByProductId.execute(String(args?.pId ?? ''))

        return result?.data ?? []
      } catch (err) {
        console.error(err)

        return []
      }
    },
    /**
     * Lista TODOS los complementos (extras) de la tienda que se manejan por
     * inventario y tienen existencias (`manageStock = true`, `stock > 0`).
     * A diferencia de `ExtProductFoodsAll` (que requiere `pId`), esta query no
     * necesita un producto: devuelve el catálogo completo de complementos con
     * stock para la vista "Unidades en inventario".
     */
    ExtProductFoodsInStock: async (_: GraphQLResolveInfo, _args: Record<string, never>, context: GraphQLContext) => {
      try {
        const services = ProductExtraServicesTenantFactory(context.restaurant ?? '')
        const result = await services.getAllInStock.execute()
        return result?.data ?? []
      } catch (err) {
        console.error(err)
        return []
      }
    }
  },
  Mutation: {
    // Single-image API on top of the gallery (cover).
    setImageExtraProduct: async (
      _: GraphQLResolveInfo,
      args: { input: { exPid: string, image: unknown } },
      context: GraphQLContext
    ) => {
      const idStore = new ContextValidator(context).validateUserSession() ?? ''
      const { exPid, image } = args.input
      const result = await CatalogImagesServiceFactory(idStore).replaceCover('EXTRA', exPid, image)
      return { success: result.success, message: result.message, data: result.success ? { exPid, extraImage: result.fileName } : null }
    },
    removeImageExtraProduct: async (
      _: GraphQLResolveInfo,
      args: { exPid: string },
      context: GraphQLContext
    ) => {
      const idStore = new ContextValidator(context).validateUserSession() ?? ''
      const result = await CatalogImagesServiceFactory(idStore).removeCover('EXTRA', args.exPid)
      // `fileName` is the promoted cover (null when no image is left).
      return { success: result.success, message: result.message, data: result.success ? { exPid: args.exPid, extraImage: result.fileName } : null }
    },
    updateMultipleExtProduct: async (
      _: GraphQLResolveInfo,
      args: { inputLineItems: { setData: CreateStatusTypeOrderInput[] } },
      context: GraphQLContext
    ) => {
      const validator = new ContextValidator(context)
      const idStore = validator.validateUserSession()
      const values = args.inputLineItems.setData.map(item => ({
        ...item,
        idStore: idStore ?? ''
      }))
      for (const val of values) {
        const { error } = productExtraSchema.validate(
          val,
          { abortEarly: false }
        )
        if (error) {
          return {
            success: false,
            data: null,
            message: 'Error de validación',
            errors: error?.details.map(e => ({
              message: e.message,
              path: e.path,
              type: e.type,
              context: e.context
            }))
          }
        }
      }

      const services = ProductExtraServicesTenantFactory(context.restaurant ?? '')
      const result = await services.create.execute(values, context.restaurant ?? '')
      if (result.success) {
        // Inventario: registra el movimiento inicial (IN) en el kardex
        // (stock_history) por cada complemento creado que maneje stock,
        // tratándolo como un producto real.
        const createdExtras = Array.isArray(result.data) ? result.data : []
        const extraStock = ExtraStockServicesTenantFactory(context.restaurant ?? '', context.pubsub)
        await Promise.all(
          createdExtras.map((extra: any) => {
            const stockValue = Number(extra?.stock) || 0
            if (!extra?.manageStock || stockValue <= 0 || !extra?.exPid) return null
            return extraStock.registerInitialStock(extra.exPid, stockValue)
          })
        )
        return {
          success: result.success,
          message: result.message,
          data: createdExtras
        }
      }
      return {
        success: result.success,
        message: result.message,
        errors: result.errors ?? [],
        data: []
      }
    },
    deleteExtraProduct: async (
      _: GraphQLResolveInfo,
      args: { id: string, state: number },
      context: GraphQLContext
    ) => {
      const validator = new ContextValidator(context)
      const idStore = validator.validateUserSession()

      const { id, state } = args ?? {
        id: '',
        state: null
      }
      try {
        const services = ProductExtraServicesTenantFactory(idStore ?? '')
        const result = await services.delete.execute({ id, state })
        // Tiempo real: las demás sesiones (edición, punto de venta) lo quitan de inmediato.
        // Solo al eliminar (state 1 → INACTIVE); cualquier otro state lo reactiva.
        if ((result as { success?: boolean } | null)?.success && id && Number(state) === 1) {
          publishInventoryRemoval(context.restaurant ?? idStore ?? '', [{ unitType: 'EXTRA', unitId: String(id) }])
        }
        return result
      } catch (err) {
        return {
          success: false,
          message: err instanceof Error ? err.message : 'Unexpected error',
          data: null
        }
      }
    },
    editExtraProductFoods: async (
      _: GraphQLResolveInfo,
      args: { exPid: string; extraName: string; extraPrice: number; manageStock?: boolean; stock?: number },
      context: GraphQLContext
    ) => {
      const { exPid, extraName, extraPrice, manageStock, stock } = args
      try {
        const services = ProductExtraServicesTenantFactory(context.restaurant ?? '')
        // 1) Update catalog fields (name, price, manageStock flag). The stock
        //    column itself is applied via the inventory service below so the
        //    kardex stays consistent (single movement, no double counting).
        const result = await services.update.execute({ exPid, extraName, extraPrice, manageStock, stock }) as any
        if (!result?.success) {
          return result
        }

        // 2) Apply the stock change through the inventory service when the
        //    complement manages stock and a target stock was provided.
        //    Raising the stock of an existing complement is an INVENTORY ENTRY,
        //    so we register ONLY the positive difference as a RESTOCK (IN) move
        //    via `restock(delta)`. `restock` adds exactly `delta` to the stock
        //    and writes a single RESTOCK row to stock_history (meta.kind=EXTRA),
        //    so the physical stock and the kardex stay consistent with no
        //    duplicate movements. The edit UI already prevents lowering the
        //    stock; we additionally guard here and never decrement from edit
        //    (delta <= 0 produces no movement). Reservations, sales (DECREMENT)
        //    and releases are untouched. When manageStock is false we do NOT
        //    touch inventory (the extra is not stock-controlled).
        const change = result?.stockChange
        // Stock control switched: commit the units already ordered in open tabs (on) or
        // release them (off), atomically with an outbox row; then every device updates.
        if (change?.managementChanged) {
          const storeId = context.restaurant ?? ''
          await new SequelizeCashRepository(storeId).transaction(async tx =>
            new InventoryLedger(tx, storeId).syncManagement({ unitType: 'EXTRA', unitId: exPid }, Boolean(change.manageStock)))
          scheduleInventoryFlush(storeId)
        }
        if (change?.manageStock && change?.targetStock !== undefined) {
          const target = Number(change.targetStock)
          const previous = Number(change.previousStock ?? 0)
          const delta = target - previous
          if (Number.isFinite(delta) && delta > 0) {
            const extraStock = ExtraStockServicesTenantFactory(context.restaurant ?? '', context.pubsub)
            await extraStock.restock(exPid, delta)
            scheduleInventoryFlush(context.restaurant ?? '')
          }
        }

        return result
      } catch (err) {
        return {
          success: false,
          message: err instanceof Error ? err.message : 'Unexpected error',
          data: null
        }
      }
    }
  }
}
