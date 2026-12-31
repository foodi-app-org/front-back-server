import { randomUUID } from 'node:crypto'

import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { STOCK_SWITCH_OFF, STOCK_SWITCH_ON } from '@modules/stock/domain/stock-movement'
import { publishCatalogUpdated, publishInventoryRemoval, scheduleInventoryFlush } from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'
import { InventoryLedger } from '@modules/stock/infrastructure/reservations/inventory-ledger'
import { COST_REQUIRED_MESSAGE, wouldLoseCost } from '@modules/stock/infrastructure/uncosted-entry.guard'
import { hasPermission } from '@shared/infrastructure/authorization/permission-catalog'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { ContextValidator } from '@shared/utils/context-validator'
import { getTenantName } from '@shared/utils/tenant.utils'
import { GraphQLResolveInfo } from 'graphql'

import { GraphQLContext } from '../../../../../shared/types/context'
import { CatalogImagesServiceFactory } from '../../../../catalog_images/main/catalog-images.factory'
import { ExtraStockServicesTenantFactory } from '../../../infrastructure/inventory/extra-stock.factory'
import { productExtraEditSchema, productExtraSchema } from '../../../infrastructure/validators/product-extra.validator'
import { ProductExtraServicesTenantFactory } from '../../../main/factories/product-extra-services.factory'

type CreateStatusTypeOrderInput = {
  extraPrice: number,
  exState: number,
  extraName: string,
  pId: string,
  manageStock?: boolean,
  stock?: number
}

/** Mismo permiso que exige desactivar un producto con unidades comprometidas. */
const canApproveInventory = (context: GraphQLContext): boolean => {
  const access = context.access

  return Boolean(access && access.idStore === context.restaurant && (access.isOwner || hasPermission(access.permissions, 'inventory', 'approve')))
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

        // null: no se pudo leer. Una lista vacía afirmaría que no hay eliminados.
        return result?.success ? result.data ?? [] : null
      } catch (err) {
        console.error(err)

        return null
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
      const values: CreateStatusTypeOrderInput[] = []

      for (const val of args.inputLineItems.setData.map(item => ({
        ...item,
        idStore: idStore ?? ''
      }))) {
        const { error, value } = productExtraSchema.validate(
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
        values.push(value)
      }

      const services = ProductExtraServicesTenantFactory(context.restaurant ?? '')
      const extraStock = ExtraStockServicesTenantFactory(context.restaurant ?? '', context.pubsub)
      let result = { success: false, message: 'No product extras were created', errors: [], data: [] } as Awaited<ReturnType<typeof services.create.execute>>

      try {
        // Complementos y su entrada inicial en el kardex: todo o nada.
        await new SequelizeCashRepository(context.restaurant ?? '').transaction(async (_tx, transaction) => {
          result = await services.create.execute(values, context.restaurant ?? '', transaction)
          if (!result.success) throw new Error(result.message)
          for (const extra of (Array.isArray(result.data) ? result.data : []) as Array<{ exPid?: string, manageStock?: boolean, stock?: number }>) {
            const units = Number(extra.stock) || 0

            if (extra.manageStock && units > 0 && extra.exPid && !result.replayed?.includes(String(extra.exPid))) {
              await extraStock.registerInitialStock(extra.exPid, units, transaction, context.User?.id ?? null)
            }
          }
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unexpected error'

        result = result.success ? { success: false, message, errors: [{ message }], data: [] } : result
      }
      if (result.success) {
        return {
          success: result.success,
          message: result.message,
          data: Array.isArray(result.data) ? result.data : []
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
      args: { id: string, state: number, confirmOpenAccounts?: boolean | null },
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
        const result = await services.delete.execute({
          id, state,
          ...(args?.confirmOpenAccounts ? { confirmOpenAccounts: true } : {}),
          ...(canApproveInventory(context) ? { canApprove: true } : {})
        })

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
      args: {
        exPid: string, extraName?: string | null, extraPrice?: number | null, manageStock?: boolean | null, stock?: number | null
        expectedName?: string | null, expectedPrice?: number | null, expectedStock?: number | null
      },
      context: GraphQLContext
    ) => {
      const { exPid, expectedName, expectedPrice, expectedStock } = args

      try {
        const storeId = context.restaurant ?? ''
        const { error, value } = productExtraEditSchema.validate({
          extraName: args.extraName ?? undefined, extraPrice: args.extraPrice ?? undefined, stock: args.stock ?? undefined
        })

        if (error) return { success: false, message: error.details[0].message, data: null }
        const { extraName, extraPrice, stock } = value as { extraName?: string, extraPrice?: number, stock?: number }
        const services = ProductExtraServicesTenantFactory(storeId)
        const extraStock = ExtraStockServicesTenantFactory(storeId, context.pubsub)
        const actorId = context.User?.id ?? null
        const unit = { unitType: 'EXTRA' as const, unitId: String(exPid) }
        // Todo en UNA transacción con el complemento bloqueado: la diferencia de existencia se calcula sobre lo que
        // hay en ese momento, así dos envíos iguales no suman dos veces.
        const result = await new SequelizeCashRepository(storeId).transaction(async (tx, transaction) => {
          const ledger = new InventoryLedger(tx, storeId)

          await ledger.lock([unit])
          const row = (await ledger.stock([unit])).get(`EXTRA:${unit.unitId}`)
          const onHand = row?.onHand ?? 0
          const managed = args.manageStock ?? row?.managed ?? false

          if (managed && row && stock !== undefined && expectedStock != null && Number(expectedStock) !== onHand && stock !== onHand) {
            const message = `La existencia cambió: ahora hay ${onHand}. Revisa la cantidad y confirma de nuevo.`

            return { success: false, message, data: null, errors: [{ type: 'INVENTORY_STOCK_CHANGED', message, path: ['stock'] }] }
          }
          // Units without cost never enter an extra whose cost is known.
          const raises = managed && row !== undefined && stock !== undefined && stock > onHand

          if (raises && await wouldLoseCost(transaction, storeId, unit, onHand)) {
            return { success: false, message: COST_REQUIRED_MESSAGE, data: null }
          }
          // Catalog fields (name, price, manageStock flag). Lowering the stock is rejected here.
          const updated = await services.update.execute({
            exPid: unit.unitId, extraName, extraPrice, stock, manageStock: args.manageStock ?? undefined,
            expected: { extraName: expectedName, extraPrice: expectedPrice }
          }, transaction) as Awaited<ReturnType<typeof services.update.execute>> & { stockChange?: { managementChanged: boolean, manageStock: boolean } }

          if (!updated?.success) return updated

          // Stock control switched: commit the units already ordered in open tabs (on) or release them (off).
          if (updated.stockChange?.managementChanged) {
            await ledger.syncManagement(unit, updated.stockChange.manageStock)
            // El interruptor queda en el kardex con quién lo movió; no cambia unidades (la columna se conserva).
            await models.StockHistory.schema(getTenantName(storeId)).create({
              id: randomUUID(), pId: unit.unitId, delta: 0, type: 'ADJUST',
              meta: JSON.stringify({ reason: updated.stockChange.manageStock ? STOCK_SWITCH_ON : STOCK_SWITCH_OFF, previous: onHand, target: onHand, actorId, kind: 'EXTRA', exPid: unit.unitId }),
              createdAt: new Date(), updatedAt: new Date()
            }, { transaction, returning: false })
          }
          // Raising the stock is an inventory entry: one RESTOCK row with the difference.
          if (raises) await extraStock.restock(unit.unitId, stock - onHand, transaction, { actorId })

          return updated
        })

        if (result?.success) {
          scheduleInventoryFlush(storeId)
          // Las cajas releen el catálogo: el POS vuelve a poner precio a las líneas abiertas de este complemento.
          publishCatalogUpdated(storeId, [unit])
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
