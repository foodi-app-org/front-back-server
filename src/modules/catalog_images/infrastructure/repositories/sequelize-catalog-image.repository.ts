import { Op } from 'sequelize'

import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { CatalogImage, CatalogImageEntity } from '../../domain/catalog-image'
import { SequelizeCatalogImageModel } from '../db/sequelize/models/sequelize-catalog-image.model'

/** Persistence port used by the gallery service (easy to fake in tests). */
export interface CatalogImageRepository {
  list(entityType: CatalogImageEntity, entityId: string): Promise<CatalogImage[]>
  add(entityType: CatalogImageEntity, entityId: string, fileName: string, position: number, isCover: boolean): Promise<CatalogImage>
  remove(imageId: string): Promise<void>
  setPositions(entityType: CatalogImageEntity, entityId: string, orderedIds: string[]): Promise<void>
  setCover(entityType: CatalogImageEntity, entityId: string, imageId: string): Promise<void>
  /** False when the image no longer exists (nothing was updated). */
  replaceFile(imageId: string, fileName: string): Promise<boolean>
  /** Whether records outside the gallery (e.g. sold products of orders) still use the file. */
  isFileReferencedElsewhere(entityType: CatalogImageEntity, fileName: string): Promise<boolean>
  /** Whether the product / complement / category exists in this store. */
  entityExists(entityType: CatalogImageEntity, entityId: string): Promise<boolean>
  /** Mirrors the cover into the entity's single-image column (null = no image). */
  writeCover(entityType: CatalogImageEntity, entityId: string, fileName: string | null): Promise<void>
}

/** Legacy single-image column of each entity (kept in sync with the gallery cover). */
const ENTITY_TARGETS = {
  PRODUCT: { model: () => models.Product, idColumn: 'pId', imageColumn: 'ProImage' },
  EXTRA: { model: () => models.ProductExtra, idColumn: 'exPid', imageColumn: 'extraImage' },
  CATEGORY: { model: () => models.CategoryProduct, idColumn: 'carProId', imageColumn: 'ProImage' }
} as const

const toImage = (row: SequelizeCatalogImageModel): CatalogImage => {
  const value = row.get()
  return {
    imageId: value.imageId,
    entityType: value.entityType as CatalogImageEntity,
    entityId: value.entityId,
    fileName: value.fileName,
    position: Number(value.position) || 0,
    isCover: Boolean(value.isCover),
    createdAt: value.createdAt
  }
}

export class SequelizeCatalogImageRepository implements CatalogImageRepository {
  constructor (
    private readonly tenant: string,
    private readonly idStore: string
  ) {}

  private get model () {
    return SequelizeCatalogImageModel.schema(this.tenant)
  }

  async list (entityType: CatalogImageEntity, entityId: string): Promise<CatalogImage[]> {
    const rows = await this.model.findAll({
      where: { entityType, entityId },
      order: [['position', 'ASC'], ['createdAt', 'ASC']]
    })
    return rows.map(toImage)
  }

  async add (entityType: CatalogImageEntity, entityId: string, fileName: string, position: number, isCover: boolean): Promise<CatalogImage> {
    const row = await this.model.create({ idStore: this.idStore, entityType, entityId, fileName, position, isCover })
    return toImage(row)
  }

  async remove (imageId: string): Promise<void> {
    await this.model.destroy({ where: { imageId } })
  }

  async setPositions (entityType: CatalogImageEntity, entityId: string, orderedIds: string[]): Promise<void> {
    await Promise.all(orderedIds.map(async (imageId, position) => {
      await this.model.update({ position, updatedAt: new Date() }, { where: { imageId, entityType, entityId } })
    }))
  }

  async setCover (entityType: CatalogImageEntity, entityId: string, imageId: string): Promise<void> {
    await this.model.update({ isCover: false }, { where: { entityType, entityId, imageId: { [Op.ne]: imageId } } })
    await this.model.update({ isCover: true, updatedAt: new Date() }, { where: { entityType, entityId, imageId } })
  }

  async replaceFile (imageId: string, fileName: string): Promise<boolean> {
    const [affected] = await this.model.update({ fileName, updatedAt: new Date() }, { where: { imageId } })
    return affected > 0
  }

  async isFileReferencedElsewhere (entityType: CatalogImageEntity, fileName: string): Promise<boolean> {
    // Orders copy the product image into product_models_sold (order detail, dashboard).
    if (entityType !== 'PRODUCT') return false
    const used = await models.ProductSold.schema(this.tenant).count({ where: { ProImage: fileName } })
    return used > 0
  }

  async entityExists (entityType: CatalogImageEntity, entityId: string): Promise<boolean> {
    const target = ENTITY_TARGETS[entityType]
    const found = await (target.model() as any).schema(this.tenant).findOne({
      where: { [target.idColumn]: entityId },
      attributes: [target.idColumn]
    })
    return Boolean(found)
  }

  async writeCover (entityType: CatalogImageEntity, entityId: string, fileName: string | null): Promise<void> {
    const target = ENTITY_TARGETS[entityType]
    await (target.model() as any).schema(this.tenant).update(
      { [target.imageColumn]: fileName },
      { where: { [target.idColumn]: entityId } }
    )
  }
}
