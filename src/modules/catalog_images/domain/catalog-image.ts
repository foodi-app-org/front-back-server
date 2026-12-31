/** What a gallery image belongs to. */
export type CatalogImageEntity = 'PRODUCT' | 'EXTRA' | 'CATEGORY'

export const CATALOG_IMAGE_ENTITIES: readonly CatalogImageEntity[] = ['PRODUCT', 'EXTRA', 'CATEGORY']

/** Maximum images per item. */
export const CATALOG_IMAGE_LIMITS: Readonly<Record<CatalogImageEntity, number>> = {
  PRODUCT: 8,
  EXTRA: 4,
  CATEGORY: 4
}

/** Permission (view) required to change the images of each entity. */
export const CATALOG_IMAGE_VIEW: Readonly<Record<CatalogImageEntity, 'products' | 'categories'>> = {
  PRODUCT: 'products',
  EXTRA: 'products',
  CATEGORY: 'categories'
}

/**
 * Image a product shows when it has no gallery image (what product creation
 * writes). Complements and categories keep NULL.
 */
export const PRODUCT_PLACEHOLDER_IMAGE = '/images/placeholder-image.webp'

export const isCatalogImageEntity = (value: unknown): value is CatalogImageEntity =>
  typeof value === 'string' && (CATALOG_IMAGE_ENTITIES as readonly string[]).includes(value)

export interface CatalogImage {
  imageId: string
  entityType: CatalogImageEntity
  entityId: string
  fileName: string
  position: number
  isCover: boolean
  createdAt?: Date
}

/** Units a table row can point to. */
export type CatalogUnitType = 'PRODUCT' | 'EXTRA'
export interface CatalogUnitRef { unitType: CatalogUnitType, unitId: string }

/** What a table row needs to identify a unit: its cover and its SKU (complements have none). */
export interface CatalogUnitCard extends CatalogUnitRef { image: string | null, sku: string | null }

/** Maximum units per request. */
export const CATALOG_UNIT_CARDS_LIMIT = 500

/**
 * Picks the cover: the image flagged as cover, otherwise the first by position.
 * The cover is mirrored into the legacy single-image column of the entity so
 * POS, cards and tickets keep working unchanged.
 */
export const pickCover = (images: CatalogImage[]): CatalogImage | null => {
  if (images.length === 0) return null
  const ordered = [...images].sort((a, b) => a.position - b.position)

  return ordered.find(image => image.isCover) ?? ordered[0]
}

/** Only files of this entity can be deleted (never a path coming from the DB). */
export const isOwnedFile = (fileName: string | null | undefined, entityId: string): fileName is string =>
  typeof fileName === 'string' &&
  fileName.length > 0 &&
  !/[\\/]/.test(fileName) &&
  fileName !== '.' && fileName !== '..' &&
  fileName.includes(entityId)
