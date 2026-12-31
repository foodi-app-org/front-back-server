import { publishCatalogUpdated } from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'

import { requirePermission } from '../../../../shared/infrastructure/authorization/authorize'
import { GraphQLContext } from '../../../../shared/types/context'
import {
 CATALOG_IMAGE_VIEW, CatalogImageEntity, CatalogUnitRef, isCatalogImageEntity
} from '../../domain/catalog-image'
import { CatalogImagesServiceFactory } from '../../main/catalog-images.factory'

interface EntityArgs { entityType: CatalogImageEntity, entityId: string }

/** Store of the caller; changes also require `<view>.update` for that entity type. */
const serviceFor = (context: GraphQLContext, entityType: CatalogImageEntity, action: 'read' | 'update') => {
  if (!context.restaurant) throw new Error('Restaurant is required in context')
  if (!context.User?.id) throw new Error('Authentication is required')
  if (!isCatalogImageEntity(entityType)) throw new Error('Tipo de elemento no válido.')
  requirePermission(context, CATALOG_IMAGE_VIEW[entityType], action)

  return CatalogImagesServiceFactory(context.restaurant)
}
/**
 * Tiempo real: la portada se copia a la imagen del producto/complemento/categoría, así que
 * tras un cambio correcto las demás sesiones (punto de venta) refrescan su catálogo.
 * @param context - Contexto de la petición.
 * @param result - Resultado de la operación de galería.
 * @returns El mismo resultado.
 */
const notifyGalleryChange = <T extends { success?: boolean } | null | undefined>(context: GraphQLContext, result: T): T => {
  if (result?.success === true && context.restaurant) publishCatalogUpdated(context.restaurant)

  return result
}

export const catalogImagesResolvers = {
  Query: {
    // Permiso: QUERY_POLICIES. Con cualquiera de esos permisos se consulta la portada y el SKU de cualquier unidad de la propia tienda por id.
    catalogUnitCards: async (_: unknown, { units }: { units: CatalogUnitRef[] }, context: GraphQLContext) => {
      if (!context.restaurant) throw new Error('Restaurant is required in context')
      if (!context.User?.id) throw new Error('Authentication is required')

      return await CatalogImagesServiceFactory(context.restaurant).unitCards(units)
    },
    catalogImages: async (_: unknown, args: EntityArgs, context: GraphQLContext) => {
      const result = await serviceFor(context, args.entityType, 'read').list(args.entityType, args.entityId)

      return result.data
    }
  },
  Mutation: {
    addCatalogImages: async (_: unknown, args: EntityArgs & { images: unknown[] }, context: GraphQLContext) =>
      notifyGalleryChange(context, await serviceFor(context, args.entityType, 'update').add(args.entityType, args.entityId, args.images)),
    removeCatalogImage: async (_: unknown, args: EntityArgs & { imageId: string }, context: GraphQLContext) =>
      notifyGalleryChange(context, await serviceFor(context, args.entityType, 'update').remove(args.entityType, args.entityId, args.imageId)),
    reorderCatalogImages: async (_: unknown, args: EntityArgs & { imageIds: string[] }, context: GraphQLContext) =>
      notifyGalleryChange(context, await serviceFor(context, args.entityType, 'update').reorder(args.entityType, args.entityId, args.imageIds)),
    setCatalogImageCover: async (_: unknown, args: EntityArgs & { imageId: string }, context: GraphQLContext) =>
      notifyGalleryChange(context, await serviceFor(context, args.entityType, 'update').setCover(args.entityType, args.entityId, args.imageId))
  }
}
