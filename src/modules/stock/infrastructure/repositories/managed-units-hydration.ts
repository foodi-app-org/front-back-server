import { Op } from 'sequelize'

import type { ProductListMetricsSelection } from '@modules/products/domain/repositories/products.repository'
import { SequelizeProductRepository } from '@modules/products/infrastructure/repositories/sequelize.controller.repository'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'

import type { ManagedUnitRow } from '../../domain/types'

/**
 * Columnas del producto que consume el listado de existencias (mismas que pide
 * `productFoodsAll` en el listado general, más las que necesitan los
 * resolvers de campo de ProductFood: taxPreview, stockStatus, getOneTags).
 */
export const MANAGED_PRODUCT_ATTRIBUTES = [
  'pId', 'idStore', 'pName', 'pCode', 'ProBarCode', 'ProImage', 'ProPrice', 'ProDescuento', 'ProDescription',
  'ProOutstanding', 'ProDelivery', 'valueDelivery', 'tgId', 'vat', 'taxCode', 'priceIncludesTax', 'itemType', 'measureUnit',
  'stock', 'manageStock', 'minStock', 'maxStock', 'carProId', 'pState', 'createdAt', 'updatedAt'
] as const

const TAG_ATTRIBUTES = ['tgId', 'idStore', 'idUser', 'nameTag', 'state'] as const

/** Qué pidió el cliente bajo `data` (cada parte se carga solo si se seleccionó). */
export interface ManagedUnitsSelection {
  product: boolean
  tags: boolean
  ownerName: boolean
  metrics: ProductListMetricsSelection
}

export type HydratedManagedUnit = ManagedUnitRow & {
  /** Fila de producto (solo kind = PRODUCT) con la forma de ProductFood. */
  product?: Record<string, unknown> | null
  /** Complementos: nombre del producto dueño. */
  ownerName?: string | null
}

const unique = (values: Array<string | null | undefined>): string[] => [...new Set(values.filter((value): value is string => Boolean(value)))]

/**
 * Completa una página de unidades gestionadas sin N+1: como máximo una
 * consulta por fuente (productos, dueños de complementos, etiquetas) más las
 * métricas agrupadas del listado de productos (`getListMetrics`), todas
 * acotadas a los ids de la página. Los valores quedan pre-resueltos en la fila
 * (`getOneTags`, `totalSold`, `extrasCount`, `getAllAvailableProduct`), que los
 * resolvers de campo de ProductFood respetan.
 */
export const hydrateManagedUnits = async (
  tenant: string,
  idStore: string,
  rows: ManagedUnitRow[],
  selection: ManagedUnitsSelection
): Promise<HydratedManagedUnit[]> => {
  const productIds = selection.product ? unique(rows.filter(row => row.kind === 'PRODUCT').map(row => row.id)) : []
  const ownerIds = selection.ownerName ? unique(rows.filter(row => row.kind === 'EXTRA').map(row => row.ownerId)) : []
  const wantsMetrics = selection.metrics.sold || selection.metrics.extras || selection.metrics.availability
  const [products, owners, metrics] = await Promise.all([
    productIds.length > 0
      ? models.Product.schema(tenant).findAll({
        attributes: [...MANAGED_PRODUCT_ATTRIBUTES],
        where: { pId: { [Op.in]: productIds } },
        raw: true
      }) as unknown as Promise<Array<Record<string, unknown>>>
      : Promise.resolve([]),
    ownerIds.length > 0
      ? models.Product.schema(tenant).findAll({
        attributes: ['pId', 'pName'],
        where: { pId: { [Op.in]: ownerIds } },
        raw: true
      }) as unknown as Promise<Array<{ pId: string, pName: string | null }>>
      : Promise.resolve([]),
    productIds.length > 0 && wantsMetrics
      ? new SequelizeProductRepository(tenant).getListMetrics(productIds, selection.metrics, idStore || undefined)
      : Promise.resolve(new Map())
  ])
  const tagIds = selection.tags ? unique(products.map(product => product.tgId as string | null)) : []
  const tags = tagIds.length > 0
    ? await models.TagProduct.schema(tenant).findAll({
      attributes: [...TAG_ATTRIBUTES],
      where: { tgId: { [Op.in]: tagIds }, ...(idStore ? { idStore } : {}) },
      raw: true
    }) as unknown as Array<Record<string, unknown> & { tgId: string }>
    : []
  const tagsById = new Map(tags.map(tag => [String(tag.tgId), tag]))
  const productsById = new Map(products.map(product => {
    const entry = metrics.get(String(product.pId))
    const hydrated: Record<string, unknown> = { ...product }

    if (selection.tags) hydrated.getOneTags = product.tgId ? tagsById.get(String(product.tgId)) ?? null : null
    if (entry && selection.metrics.sold) hydrated.totalSold = entry.totalSold
    if (entry && selection.metrics.extras) hydrated.extrasCount = entry.extrasCount
    if (entry && selection.metrics.availability) hydrated.getAllAvailableProduct = entry.availability

    return [String(product.pId), hydrated]
  }))
  const ownerNames = new Map(owners.map(owner => [String(owner.pId), owner.pName ?? null]))

  return rows.map(row => ({
    ...row,
    product: row.kind === 'PRODUCT' ? productsById.get(row.id) ?? null : null,
    ownerName: row.kind === 'EXTRA' && row.ownerId ? ownerNames.get(row.ownerId) ?? null : null
  }))
}
