import { GraphQLResolveInfo } from 'graphql'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { IProduct } from '@modules/products/domain'
import {
 publishCatalogUpdated, publishInventoryRemoval, scheduleInventoryFlush
} from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'
import { InventoryLedger } from '@modules/stock/infrastructure/reservations/inventory-ledger'
import { loadTaxProfile } from '@modules/taxes/infrastructure/load-tax-profile'
import { canManageStoreSettings } from '@shared/infrastructure/authorization/authorize'
import { hasPermission } from '@shared/infrastructure/authorization/permission-catalog'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { collectFieldNodes } from '@shared/infrastructure/graphql/selection-set'
import { ContextValidator } from '@shared/utils/context-validator'
import { LogDanger } from '@shared/utils/logger.utils'
import { getTenantName } from '@shared/utils/tenant.utils'
import { QueryProductFoodsAllArgs } from 'generated/graphql'
import { GraphQLError } from 'graphql'

import { GraphQLContext } from '../../../../../shared/types/context'
import { CatalogImagesServiceFactory } from '../../../../catalog_images/main/catalog-images.factory'
import { CategoryProductRepositoryServicesTenantFactory } from '../../../../category_products/main/factories/category_products-services.factory'
import { TagsServicesTenantFactory } from '../../../../tags/main/factories/store-services.factory'
import { PRODUCT_TAX_FORBIDDEN_MESSAGE } from '../../../application/use-cases/edit-products.usecase'
import { parseInventoryStatusFilter } from '../../../domain/services/inventory-summary.service'
import { CATEGORY_NOT_FOUND_MESSAGE, isCategoryUsable } from '../../../domain/services/product-rules'
import { diffProductTax } from '../../../domain/services/product-tax-audit'
import { resolveStockStatus, type StockSnapshot } from '../../../domain/services/stock-status.service'
import { loadLowStockThreshold } from '../../../infrastructure/low-stock-threshold.reader'
import {
 describeProductValidationError, productEditSchema, productSchema
} from '../../../infrastructure/validators'
import { ProductServicesTenantFactory } from '../../../main/factories/products-services.factory'
import { CreateMultipleProducts, CreateStatusTypeOrderInput } from '../inputs'

/** R2.08: FORBIDDEN de campo (HTTP 200), igual que authorize.ts. */
/**
 * Tiempo real: un producto que deja de estar activo (pState distinto de 1) se quita al
 * instante del catálogo y de las ventas en curso de las demás sesiones.
 * @param store - Tienda de la sesión.
 * @param product - Producto tal como quedó guardado.
 */
export const notifyProductDisabled = (store: string, product: { pId?: unknown, pState?: unknown } | null | undefined): void => {
  const pId = String(product?.pId ?? '').trim()

  if (!store || !pId || product?.pState === undefined || product?.pState === null) return
  if (Number(product.pState) === 1) return
  publishInventoryRemoval(store, [{ unitType: 'PRODUCT', unitId: pId }])
  // Sus extras activos también salen de la disponibilidad (un extra no se vende sin su producto).
  void models.ProductExtra.schema(getTenantName(store)).findAll({ where: { pId, exState: 1 }, attributes: ['exPid'], raw: true })
    .then(rows => publishInventoryRemoval(store, (rows as unknown as Array<{ exPid: string }>).map(row => ({ unitType: 'EXTRA' as const, unitId: String(row.exPid) }))))
    .catch(() => undefined)
}

/**
 * Tiempo real: un producto restaurado (pState 1) vuelve a ofrecerse al instante en los POS que recibieron el aviso
 * de baja. Encola (outbox) la disponibilidad actual del producto y de sus extras activos y la publica tras el commit.
 * Mejor esfuerzo: nunca rompe la mutación.
 * @param store - Tienda de la sesión.
 * @param pId - Producto restaurado.
 */
export const notifyProductRestored = async (store: string, pId: string): Promise<void> => {
  const id = String(pId ?? '').trim()

  if (!store || !id) return
  try {
    const rows = await models.ProductExtra.schema(getTenantName(store)).findAll({ where: { pId: id, exState: 1 }, attributes: ['exPid'], raw: true })
    const units = [
      { unitType: 'PRODUCT' as const, unitId: id },
      ...(rows as unknown as Array<{ exPid: string }>).map(row => ({ unitType: 'EXTRA' as const, unitId: String(row.exPid) }))
    ]

    await new SequelizeCashRepository(store).transaction(tx => new InventoryLedger(tx, store).enqueue(units))
    scheduleInventoryFlush(store)
  } catch (error) {
    LogDanger(`[products] availability notice after restore failed for store ${store}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const forbidProductTax = (): never => {
  throw new GraphQLError(PRODUCT_TAX_FORBIDDEN_MESSAGE, { extensions: { code: 'FORBIDDEN' } })
}
/** R2.08: crear con fiscalidad explícita (no null/'') exige el criterio de StoreSettings. */
const assertCanSetProductTax = (inputs: Array<Record<string, unknown>>, context: GraphQLContext): void => {
  if (inputs.some(input => diffProductTax(null, input).length > 0) && !canManageStoreSettings(context)) forbidProductTax()
}
/** Sacar del catálogo un producto con unidades en cuentas abiertas: mismo permiso que `disableProductWithInventory`. */
const canApproveInventory = (context: GraphQLContext): boolean => {
  const access = context.access

  return Boolean(access && access.idStore === context.restaurant && (access.isOwner || hasPermission(access.permissions, 'inventory', 'approve')))
}
const canChangeProductState = (context: GraphQLContext): boolean => {
  const access = context.access

  return Boolean(access && (access.isOwner || hasPermission(access.permissions, 'products', 'update') || hasPermission(access.permissions, 'products', 'delete')))
}

type ProductServices = ReturnType<typeof ProductServicesTenantFactory>

/** Producto que ya tiene el `pId` enviado, en cualquier estado; null = es un alta. */
const existingProduct = async (services: ProductServices, input: unknown, store: string): Promise<{ pId: string, pState: number } | null> => {
  const pId = String((input as { pId?: unknown } | undefined)?.pId ?? '').trim()

  if (!pId) return null
  const row = await services.repository.findById(pId) ?? await services.repository.findByProductAndStore(pId, store)

  return row ? { pId, pState: Number((row as { pState?: unknown }).pState) } : null
}
/** Avisa a las cajas solo si el estado cambió de verdad. */
const notifyStateChange = async (store: string, before: { pId: string, pState: number }, after: unknown): Promise<void> => {
  const pState = Number((after as { pState?: unknown } | null | undefined)?.pState ?? (before.pState === 1 ? 0 : before.pState))

  if (pState === before.pState) return
  notifyProductDisabled(store, { pId: before.pId, pState })
  if (pState === 1) await notifyProductRestored(store, before.pId)
}
const blankToNull = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null
/**
 * RT-06-03 (R2.08): un producto sin taxCode propio hereda el impuesto de su categoría (taxCode o
 * actividad eaId); moverlo a una categoría con otra fiscalidad cambia su impuesto efectivo y exige
 * el mismo criterio que editar el impuesto. Mover entre categorías sin diferencia fiscal, o en una tienda
 * sin impuestos activos (taxEnabled=false), no lo exige.
 */
const assertCanMoveProductCategory = async (store: string, pId: unknown, carProId: unknown, context: GraphQLContext): Promise<void> => {
  if (!pId || carProId == null || canManageStoreSettings(context)) return
  // Sin impuestos activos la categoría no cambia ningún impuesto efectivo: no se exige el permiso fiscal.
  if (!(await loadTaxProfile(store))?.taxEnabled) return
  const found = await ProductServicesTenantFactory(store).findById.execute(String(pId))
  const product = (found?.data ?? null) as { taxCode?: string | null, carProId?: string | null } | null

  if (!product || String(product.carProId ?? '') === String(carProId) || blankToNull(product.taxCode) !== null) return
  const categories = CategoryProductRepositoryServicesTenantFactory(store)
  const [before, after] = await Promise.all([
    product.carProId ? categories.getOne.execute(String(product.carProId)) : null,
    categories.getOne.execute(String(carProId))
  ])
  const fiscal = (category: { taxCode?: string | null, eaId?: string | null } | null | undefined) =>
    `${blankToNull(category?.taxCode) ?? ''}|${blankToNull(category?.eaId) ?? ''}`

  if (fiscal(before) !== fiscal(after)) forbidProductTax()
}
const pageArgs = (args: { page?: number | null, max?: number | null }) => ({
  page: Math.max(1, Math.trunc(Number(args.page) || 1)),
  max: Math.min(100, Math.max(1, Math.trunc(Number(args.max) || 20)))
})

import type { ProductListMetricsSelection } from '../../../domain/repositories/products.repository'

/**
 * Métricas de `productFoodsAll` que el cliente pidió bajo `data`. Sin `info`
 * (llamada directa) devuelve todas, igual que el default del caso de uso.
 */
export const requestedListMetrics = (info?: GraphQLResolveInfo): ProductListMetricsSelection => {
  if (!info?.fieldNodes) return { sold: true, extras: true, availability: true }
  const dataSets = info.fieldNodes.flatMap(node => collectFieldNodes(node.selectionSet, info, 'data'))
  const has = (field: string) => dataSets.some(set => collectFieldNodes(set, info, field).length > 0)

  return { sold: has('totalSold'), extras: has('extrasCount'), availability: has('getAllAvailableProduct') }
}

export const productResolvers = {
  ProductFood: {
    /** Estado de inventario con la regla única (mínimo propio o umbral de la tienda). */
    stockStatus: async (parent: StockSnapshot & { dataValues?: StockSnapshot }, _args: unknown, context: GraphQLContext) => {
      const source = parent?.dataValues ?? parent

      return resolveStockStatus(source, await loadLowStockThreshold(context.restaurant ?? ''))
    },
    getOneTags: async (
      parent: { tgId?: string | null; getOneTags?: unknown },
      _args: unknown,
      context: GraphQLContext
    ) => {
      // Respect a pre-resolved tag object (batched by the parent query, e.g. a tab's lines).
      // A null/missing value falls through: other parents set `getOneTags: null` as a placeholder.
      if (parent?.getOneTags && typeof parent.getOneTags === 'object') {
        return parent.getOneTags
      }
      const tgId = parent?.tgId

      if (!tgId || !context.restaurant) {
        return null
      }
      const services = TagsServicesTenantFactory(context.restaurant)

      return services.getOne.execute({
        idStore: context.restaurant,
        tgId
      })
    },
    /**
     * Nested availability for a product (days + time ranges).
     * Reads from the same table the mutation writes to (`product_availables`),
     * so the admin modal and cards stay consistent with what was saved.
     * Returns an empty array when the product has no schedule.
     */
    getAllAvailableProduct: async (
      parent: { pId?: string | null; getAllAvailableProduct?: unknown },
      _args: unknown,
      context: GraphQLContext
    ) => {
      // Respect a pre-resolved value (e.g. when the parent query already
      // included the association) to avoid an extra DB round-trip.
      if (Array.isArray(parent?.getAllAvailableProduct)) {
        return parent.getAllAvailableProduct
      }
      const pId = parent?.pId

      if (!pId || !context.restaurant) {
        return []
      }
      const services = ProductServicesTenantFactory(context.restaurant)
      const result = await services.getAvailableProducts.execute(pId, context.restaurant)

      return result.data
    },
    /**
     * Alias field used by the category listing (cards). Same source of truth
     * as `getAllAvailableProduct` so the "available today" indicator matches
     * what the detail modal shows.
     */
    product_availables: async (
      parent: { pId?: string | null; product_availables?: unknown },
      _args: unknown,
      context: GraphQLContext
    ) => {
      if (Array.isArray(parent?.product_availables)) {
        return parent.product_availables
      }
      const pId = parent?.pId

      if (!pId || !context.restaurant) {
        return []
      }
      const services = ProductServicesTenantFactory(context.restaurant)
      const result = await services.getAvailableProducts.execute(pId, context.restaurant)

      return result.data
    }
  },
  Query: {
    /** Indicadores del catálogo con los filtros del listado (búsqueda, categorías, fiscal). */
    productInventorySummary: async (
      _: unknown,
      args: { search?: string | null, categories?: Array<string | null> | null, taxUnclassified?: boolean | null },
      context: GraphQLContext
    ) => {
      const store = context.restaurant ?? ''
      const repository = ProductServicesTenantFactory(store).repository

      if (typeof repository.getInventorySummary !== 'function') throw new GraphQLError('Indicadores no disponibles')

      return await repository.getInventorySummary(store, args.search?.trim() || undefined, {
        categories: (args.categories ?? []).filter(Boolean) as string[],
        taxUnclassified: args.taxUnclassified === true
      })
    },
    /** R2.07: historial de cambios de taxCode/priceIncludesTax del producto. */
    productTaxChanges: async (_: unknown, args: { pId: string, page?: number, max?: number }, context: GraphQLContext) => {
      const repository = ProductServicesTenantFactory(context.restaurant ?? '').repository
      const page = pageArgs(args)
      const { total, rows } = await repository.listTaxChanges(args.pId, page)

      return { total, page: page.page, max: page.max, items: rows.map(row => ({ ...row, createdAt: new Date(row.createdAt).toISOString() })) }
    },
    /** R4.01 (PRD-19): productos sin categoría fiscal propia y el código que heredan. */
    unclassifiedProducts: async (_: unknown, args: { page?: number, max?: number }, context: GraphQLContext) => {
      const store = context.restaurant ?? ''
      const repository = ProductServicesTenantFactory(store).repository
      const page = pageArgs(args)
      const [{ total, rows }, profile] = await Promise.all([repository.listUnclassified(page), loadTaxProfile(store)])

      return { total, page: page.page, max: page.max, inheritedTaxCode: profile.defaultTaxCode, taxEnabled: profile.taxEnabled, products: rows }
    },
    productFoodsOne: async (_: GraphQLResolveInfo, args: { pId: string }, context: GraphQLContext) => {
      const { pId } = args ?? {
        pId: ''
      }

      try {
        const services = ProductServicesTenantFactory(context.restaurant ?? '')
        const result = await services.findById.execute(pId)
        const { data } = result ?? {
          data: null
        }

        return data
      } catch (err) {
        return {
          success: false,
          message: err instanceof Error ? err.message : 'Unexpected error',
          data: null
        }
      }
    },
    /**
     * Busca un producto ACTIVO por código de barras dentro del tenant actual.
     * Seguridad multi-tenant: el store sale de `context.restaurant` (header
     * autenticado), nunca del cliente, así un código no puede traer productos
     * de otra tienda. Devuelve un resultado con `status` diferenciado
     * (FOUND / NOT_FOUND / INVALID) y maneja errores de servidor sin filtrar
     * detalles internos.
     */
    findProductByBarcode: async (
      _: GraphQLResolveInfo,
      args: { ProBarCode: string },
      context: GraphQLContext
    ) => {
      const store = context.restaurant ?? ''

      if (!store) {
        return {
          success: false,
          status: 'INVALID',
          message: 'No hay una tienda activa en la sesión.',
          barcode: '',
          data: null
        }
      }
      try {
        const services = ProductServicesTenantFactory(store)

        return await services.findByBarcode.execute(args?.ProBarCode ?? '')
      } catch (err) {
        return {
          success: false,
          status: 'ERROR',
          message: err instanceof Error ? err.message : 'Error inesperado al buscar el producto',
          barcode: '',
          data: null
        }
      }
    },
    productFoodsAll: async (
      _: GraphQLResolveInfo,
      args: QueryProductFoodsAllArgs & {
        priceMin?: number | null
        priceMax?: number | null
        orderBy?: Array<string | null> | null
        taxUnclassified?: boolean | null
        stockStatus?: string | null
      },
      context: GraphQLContext,
      info?: GraphQLResolveInfo
    ) => {
      try {
        const {
          page,
          max,
          search,
          categories,
          pState,
          priceMin,
          priceMax,
          orderBy,
          taxUnclassified,
          stockStatus
        } = args ?? {}
        const pagination = {
          max, // Máximo número de registros por página
          page // Página actual
        } as { page: number; max: number }
        const store = context.restaurant ?? ''
        const services = ProductServicesTenantFactory(store)

        return await services.productFoodsAll.execute(
          store,
          pagination,
          search,
          {
            categories: (categories ?? []).filter(Boolean) as string[],
            pState: typeof pState === 'number' ? pState : undefined,
            priceMin: typeof priceMin === 'number' ? priceMin : undefined,
            priceMax: typeof priceMax === 'number' ? priceMax : undefined,
            orderBy: (orderBy ?? []).filter(Boolean) as string[],
            taxUnclassified: taxUnclassified === true,
            stockStatus: parseInventoryStatusFilter(stockStatus)
          },
          requestedListMetrics(info)
        )
      } catch (err) {
        return {
          success: false,
          message: err instanceof Error ? err.message : 'Unexpected error',
          data: null
        }
      }
    }
  },
  Mutation: {
    updateStatusProduct: async (
      _: GraphQLResolveInfo,
      args: {
        pId: string
        pState?: number | null
        expectedState?: number | null
      },
      context: GraphQLContext
    ) => {
      try {
        // 1. Validate authenticated session.
        const validator = new ContextValidator(context)

        validator.validateUserSession()

        // 2. Get arguments.
        const pId = String(args?.pId ?? '').trim()
        const pState = args?.pState

        if (!pId) {
          return {
            success: false,
            message: 'El identificador del producto (pId) es requerido',
            data: null
          }
        }

        if (typeof pState !== 'number') {
          return {
            success: false,
            message: 'El estado del producto (pState) es requerido',
            data: null
          }
        }

        // 3. Get authenticated tenant.
        const store = context.restaurant ?? ''

        if (!store) {
          return {
            success: false,
            message: 'No hay una tienda activa en la sesión',
            data: null
          }
        }

        // 4. Execute use case using the tenant-specific factory.
        const services = ProductServicesTenantFactory(store)
        const updated = await services.updateStatusProduct.execute({
          pId,
          pState,
          ...(typeof args.expectedState === 'number' ? { expectedState: args.expectedState } : {})
        }, { canApprove: canApproveInventory(context) })

        if ((updated as { success?: boolean } | null)?.success === true) {
          notifyProductDisabled(store, { pId, pState })
          if (pState === 1) await notifyProductRestored(store, pId)
        }

        return updated
      } catch (err) {
        console.error('updateStatusProduct resolver:', err)

        return {
          success: false,
          message: err instanceof Error
            ? err.message
            : 'Error inesperado al actualizar el estado del producto',
          data: null
        }
      }
    },
    updateProductFoods: async (_: GraphQLResolveInfo, args: { input: CreateStatusTypeOrderInput }, context: GraphQLContext) => {
      const validator = new ContextValidator(context)
      const idStore = validator.validateUserSession()

      assertCanSetProductTax([args.input as unknown as Record<string, unknown>], context)
      // R7.01/N25: se respeta lo enviado (stock 0 queda en 0, manageStock false no se fuerza);
      // los defaults son los del alta (productSchema: manageStock true, stock 0). Forzar `|| 1`
      // dejaba un RESTOCK inicial fantasma de +1 en el kardex.
      const values = { ...args.input }
      const { error, value } = productSchema.validate({
        ...values,
        idStore: idStore ?? ''
      })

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
      const services = ProductServicesTenantFactory(context.restaurant ?? '')
      // Con un pId existente esta mutación cambia el estado (así se elimina desde la edición).
      const existing = await existingProduct(services, args.input, context.restaurant ?? '')

      // Crear no da derecho a sacar del catálogo, ni a devolver a él, un producto que ya existe.
      if (existing && !canChangeProductState(context)) {
        return { success: false, data: null, message: `No tienes permiso para ${existing.pState === 1 ? 'desactivar' : 'restaurar'} productos.` }
      }
      const created = await services.create.execute(value, { actorId: context.User?.id ?? null, source: 'CREATE', canApprove: canApproveInventory(context) })

      if (existing && created?.success === true) await notifyStateChange(context.restaurant ?? '', existing, created.data)

      return created
    },
    editProductFoods: async (
      _: GraphQLResolveInfo,
      args: { input: CreateStatusTypeOrderInput & { pId?: string, expected?: Record<string, unknown> | null } },
      context: GraphQLContext
    ) => {
      try {
        const { pId, expected, ...rest } = args.input ?? {}

        if (!pId) {
          return {
            success: false,
            message: 'El identificador del producto (pId) es requerido'
          }
        }
        // La edición valida los mismos límites que la creación (sin aplicar valores por defecto).
        // null/undefined = campo sin cambios (el caso de uso los descarta).
        const provided = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== null && value !== undefined))
        const { error: validationError, value: validated } = productEditSchema.validate(provided, { noDefaults: true, convert: true })

        if (validationError) {
          return { success: false, message: describeProductValidationError(validationError) }
        }
        // Se guarda lo validado (nombre recortado, montos a 2 decimales), no la entrada cruda.
        // Los null/undefined enviados se conservan tal cual (null fiscal = heredar) y lo que el
        // schema descarta (idStore, fechas) no llega al caso de uso.
        const sanitized = validated as Record<string, unknown>
        const changes = Object.fromEntries(
          Object.entries(rest)
            .filter(([key, value]) => value === null || value === undefined || key in sanitized)
            .map(([key, value]) => [key, value === null || value === undefined ? value : sanitized[key]])
        )

        await assertCanMoveProductCategory(context.restaurant ?? '', pId, (rest as { carProId?: unknown }).carProId, context)
        const services = ProductServicesTenantFactory(context.restaurant ?? '')
        const result = await services.edit.execute({ pId, ...changes }, {
          actorId: context.User?.id ?? null,
          canEditTax: canManageStoreSettings(context),
          canApprove: canApproveInventory(context),
          expected
        })

        if (result?.code === 'FORBIDDEN') forbidProductTax()
        // El formulario reenvía pState: si la edición deja el producto no activo, se avisa.
        if (result?.success === true) notifyProductDisabled(context.restaurant ?? '', { pId, pState: sanitized.pState })
        // Ya confirmado: las demás sesiones (otros equipos) releen el catálogo y el POS reprecia las
        // líneas abiertas de este producto. Mejor esfuerzo: si se pierde, el back rechaza el cobro
        // desactualizado (pricing.mismatch) y el POS refresca entonces.
        if (result?.success === true) publishCatalogUpdated(context.restaurant ?? '', [{ unitType: 'PRODUCT', unitId: String(pId) }])

        return {
          success: result?.success ?? false,
          message: result?.message ?? 'No se pudo actualizar el producto',
          code: result?.code ?? null
        }
      } catch (err) {
        if (err instanceof GraphQLError) throw err

        return {
          success: false,
          message: err instanceof Error ? err.message : 'Error inesperado al actualizar el producto'
        }
      }
    },
    setImageProducts: async (
      _: GraphQLResolveInfo,
      args: { input: { pId: string; image: any } },
      context: GraphQLContext
    ) => {
      const { pId, image } = args.input

      try {
        // Single-image API on top of the gallery: replaces (or sets) the cover.
        const result = await CatalogImagesServiceFactory(context.restaurant ?? '').replaceCover('PRODUCT', pId, image)

        return {
          success: result.success,
          message: result.message,
          data: result.success ? { pId, ProImage: result.fileName } : null
        }
      } catch (err) {
        return {
          success: false,
          message: err instanceof Error ? err.message : 'Unexpected error',
          data: null
        }
      }
    },
    updateMultipleProducts: async (_: GraphQLResolveInfo, args: { input: CreateMultipleProducts[] }, context: GraphQLContext) => {
      // Un ResponseProduct por fila y en el MISMO orden del input (también las que
      // fallan), para que el cliente sepa cuáles se crearon sin depender del SKU,
      // que ahora genera el backend ({CAT}-{NNNNNN}).
      // R2.08: si alguna fila fija la fiscalidad sin permiso, se rechaza el lote completo (nada se crea).
      assertCanSetProductTax((args.input ?? []) as unknown as Array<Record<string, unknown>>, context)
      const services = ProductServicesTenantFactory(context.restaurant ?? '')
      const results: Array<{
        success: boolean
        message: string
        data: IProduct | null
        errors: Array<{ message: string, path: Array<string | number>, type: string, context: unknown }> | null
      }> = []

      for (const product of args.input ?? []) {
        const { error, value } = productSchema.validate({
          ...product,
          idStore: context.restaurant ?? ''
        }, {
          abortEarly: true
        })

        if (error) {
          results.push({
            success: false,
            data: null,
            message: 'Error de validación',
            errors: error.details.map(e => ({
              message: e.message,
              path: e.path,
              type: e.type,
              context: e.context
            }))
          })
          continue
        }
        try {
          // Igual que updateProductFoods: con un pId existente la fila cambia su estado.
          const existing = await existingProduct(services, product, context.restaurant ?? '')

          if (existing && !canChangeProductState(context)) {
            results.push({ success: false, data: null, message: `No tienes permiso para ${existing.pState === 1 ? 'desactivar' : 'restaurar'} productos.`, errors: null })
            continue
          }
          const response = await services.create.execute(value, { actorId: context.User?.id ?? null, source: 'BULK', canApprove: canApproveInventory(context) })

          if (existing && response?.success === true) await notifyStateChange(context.restaurant ?? '', existing, response.data)
          results.push({
            success: Boolean(response?.success && response?.data),
            message: response?.message ?? '',
            data: (response?.data as IProduct | null) ?? null,
            errors: null
          })
        } catch (cause) {
          results.push({
            success: false,
            data: null,
            message: cause instanceof Error ? cause.message : 'No fue posible crear el producto',
            errors: null
          })
        }
      }

      return results
    },
    registerTagToProduct: async (
      _: GraphQLResolveInfo,
      args: { pId: string; tgId: string },
      context: GraphQLContext
    ) => {
      try {
        const { pId, tgId } = args ?? {}

        if (!pId || !tgId) {
          return {
            success: false,
            data: null,
            message: 'pId y tgId son requeridos',
            errors: [
              {
                message: 'pId y tgId son requeridos para asociar el tag',
                path: ['pId', 'tgId'],
                type: 'required'
              }
            ]
          }
        }

        const store = context.restaurant ?? ''
        // Validate the tag exists before associating it with the product.
        const tagServices = TagsServicesTenantFactory(store)
        const tag = await tagServices.getOne.execute({ idStore: store, tgId })

        if (!tag) {
          return {
            success: false,
            data: null,
            message: 'El tag no existe',
            errors: [
              {
                message: 'No se encontró un tag activo con ese tgId',
                path: ['tgId'],
                type: 'not_found'
              }
            ]
          }
        }

        // The product→tag relationship lives as the `tgId` FK on the product,
        // so associating the tag is just updating that column.
        const productServices = ProductServicesTenantFactory(store)
        const result = await productServices.edit.execute({ pId, tgId })

        return {
          success: result?.success ?? false,
          message: result?.success
            ? 'Tag asociado al producto correctamente'
            : (result?.message ?? 'No se pudo asociar el tag al producto'),
          data: result?.data ?? null
        }
      } catch (err) {
        return {
          success: false,
          data: null,
          message: err instanceof Error ? err.message : 'Error inesperado al asociar el tag',
          errors: [
            {
              message: err instanceof Error ? err.message : String(err),
              path: ['registerTagToProduct'],
              type: 'unexpected_error'
            }
          ]
        }
      }
    },
    updateProductCategory: async (
      _: GraphQLResolveInfo,
      args: { pId: string; carProId: string },
      context: GraphQLContext
    ) => {
      // Fuera del try: el FORBIDDEN fiscal no debe convertirse en { success: false }.
      await assertCanMoveProductCategory(context.restaurant ?? '', args?.pId, args?.carProId, context)
      try {
        const { pId, carProId } = args ?? {}

        if (!pId || !carProId) {
          return {
            success: false,
            data: null,
            message: 'pId y carProId son requeridos',
            errors: [
              {
                message: 'pId y carProId son requeridos para actualizar la categoría del producto',
                path: ['pId', 'carProId'],
                type: 'required'
              }
            ]
          }
        }

        const store = context.restaurant ?? ''
        // Validate the category exists before associating it with the product,
        // mirroring how `registerTagToProduct` validates the tag first.
        const categoryServices = CategoryProductRepositoryServicesTenantFactory(store)
        const category = await categoryServices.getOne.execute(carProId)

        if (!isCategoryUsable(category)) {
          return {
            success: false,
            data: null,
            message: CATEGORY_NOT_FOUND_MESSAGE,
            errors: [
              {
                message: 'No se encontró una categoría activa con ese carProId',
                path: ['carProId'],
                type: 'not_found'
              }
            ]
          }
        }

        // The product→category relationship lives as the `carProId` FK on the
        // product, so updating the category is just updating that column.
        const productServices = ProductServicesTenantFactory(store)
        const result = await productServices.edit.execute({ pId, carProId })

        // El impuesto puede heredarse de la categoría: las cajas releen el producto, igual que al editarlo.
        if (result?.success === true) publishCatalogUpdated(store, [{ unitType: 'PRODUCT', unitId: String(pId) }])

        return {
          success: result?.success ?? false,
          message: result?.success
            ? 'Categoría del producto actualizada correctamente'
            : (result?.message ?? 'No se pudo actualizar la categoría del producto'),
          data: result?.data ?? null
        }
      } catch (err) {
        return {
          success: false,
          data: null,
          message: err instanceof Error ? err.message : 'Error inesperado al actualizar la categoría',
          errors: [
            {
              message: err instanceof Error ? err.message : String(err),
              path: ['updateProductCategory'],
              type: 'unexpected_error'
            }
          ]
        }
      }
    }
  }
}
