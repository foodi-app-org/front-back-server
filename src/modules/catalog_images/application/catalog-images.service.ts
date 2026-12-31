import path from 'path'

import {
  defaultImageDir,
  removeFileQuietly,
  storeUploadedImage,
  UPLOADED_IMAGE_MAX_BYTES
} from '../../../shared/infrastructure/storage/uploaded-image'
import {
  CATALOG_IMAGE_LIMITS,
  CATALOG_UNIT_CARDS_LIMIT,
  CatalogImage,
  CatalogImageEntity,
  CatalogUnitCard,
  CatalogUnitRef,
  isCatalogImageEntity,
  isOwnedFile,
  pickCover,
  PRODUCT_PLACEHOLDER_IMAGE
} from '../domain/catalog-image'
import { CatalogImageRepository } from '../infrastructure/repositories/sequelize-catalog-image.repository'

export interface CatalogImagesResult {
  success: boolean
  message: string
  data: CatalogImage[]
  /** Per-file problems when uploading several images. */
  errors: string[]
  /**
   * addCatalogImages only: aligned with the uploaded files (position i = image
   * created for file i, or null when that file failed). Empty for other actions.
   */
  createdImageIds: Array<string | null>
}

const ENTITY_LABEL: Record<CatalogImageEntity, string> = {
  PRODUCT: 'El producto',
  EXTRA: 'El complemento',
  CATEGORY: 'La categoría'
}
const ok = (message: string, data: CatalogImage[], errors: string[] = [], createdImageIds: Array<string | null> = []): CatalogImagesResult =>
  ({ success: true, message, data, errors, createdImageIds })
const fail = (message: string, data: CatalogImage[] = [], errors: string[] = [], createdImageIds: Array<string | null> = []): CatalogImagesResult =>
  ({ success: false, message, data, errors, createdImageIds })

/**
 * Image galleries of products, complements and categories.
 * Files arrive already optimized by the client (resized, WebP, no EXIF); here
 * they are validated (type, size, limit), stored with server-generated names
 * and the cover is mirrored into the entity's single-image column.
 */
export class CatalogImagesService {
  constructor (
    private readonly repository: CatalogImageRepository,
    private readonly imageDir: string = defaultImageDir(),
    private readonly maxBytes: number = UPLOADED_IMAGE_MAX_BYTES
  ) {}

  private async guard (entityType: unknown, entityId: unknown): Promise<string | null> {
    if (!isCatalogImageEntity(entityType)) return 'Tipo de elemento no válido.'
    if (typeof entityId !== 'string' || entityId.trim() === '') return 'El elemento es obligatorio.'
    if (!(await this.repository.entityExists(entityType, entityId))) return `${ENTITY_LABEL[entityType]} no existe.`

    return null
  }

  /**
   * Cover and SKU of the units listed in a table.
   * @param units - Units shown (repeated ones are asked for once).
   * @returns Cards of the units that still exist.
   */
  async unitCards (units: CatalogUnitRef[]): Promise<CatalogUnitCard[]> {
    if (units.length > CATALOG_UNIT_CARDS_LIMIT) throw new Error(`Máximo ${CATALOG_UNIT_CARDS_LIMIT} elementos por consulta.`)
    if (units.some(unit => unit.unitType !== 'PRODUCT' && unit.unitType !== 'EXTRA')) throw new Error('Tipo de elemento no válido.')
    const idsOf = (type: CatalogUnitRef['unitType']) => [...new Set(units.filter(unit => unit.unitType === type).map(unit => unit.unitId))]

    return await this.repository.findUnitCards(idsOf('PRODUCT'), idsOf('EXTRA'))
  }

  /** Keeps exactly one cover flag and mirrors it into the entity column. */
  private async syncCover (entityType: CatalogImageEntity, entityId: string): Promise<CatalogImage[]> {
    let images = await this.repository.list(entityType, entityId)
    const cover = pickCover(images)

    if (cover && (!cover.isCover || images.filter(image => image.isCover).length > 1)) {
      await this.repository.setCover(entityType, entityId, cover.imageId)
      images = await this.repository.list(entityType, entityId)
    }
    const emptyImage = entityType === 'PRODUCT' ? PRODUCT_PLACEHOLDER_IMAGE : null

    await this.repository.writeCover(entityType, entityId, cover?.fileName ?? emptyImage)

    return images
  }

  /**
   * Deletes the file unless another image of the item still uses it, or a
   * historical record (e.g. a sold product of an order) still points to it.
   */
  private async deleteFileIfUnused (image: CatalogImage, remaining: CatalogImage[]): Promise<void> {
    if (!isOwnedFile(image.fileName, image.entityId)) return
    if (remaining.some(other => other.fileName === image.fileName)) return
    try {
      if (await this.repository.isFileReferencedElsewhere(image.entityType, image.fileName)) return
    } catch {
      // The DB change is already applied: keep the file (safe) instead of failing the mutation.
      return
    }
    await removeFileQuietly(path.join(this.imageDir, image.fileName))
  }

  async list (entityType: CatalogImageEntity, entityId: string): Promise<CatalogImagesResult> {
    if (!isCatalogImageEntity(entityType) || !entityId) return fail('Elemento no válido.')

    return ok('OK', await this.repository.list(entityType, entityId))
  }

  async add (entityType: CatalogImageEntity, entityId: string, uploads: unknown[]): Promise<CatalogImagesResult> {
    const inputs = Array.isArray(uploads) ? uploads : []
    // Aligned with `inputs`: the image created for each file, null when it failed.
    const createdImageIds: Array<string | null> = inputs.map(() => null)
    const invalid = await this.guard(entityType, entityId)

    if (invalid) return fail(invalid, [], [], createdImageIds)

    const files = inputs.filter(Boolean)

    if (files.length === 0) return fail('Selecciona al menos una imagen.', [], [], createdImageIds)

    const current = await this.repository.list(entityType, entityId)
    const limit = CATALOG_IMAGE_LIMITS[entityType]

    if (current.length + files.length > limit) {
      return fail(`Máximo ${limit} imágenes. Ya tiene ${current.length}; puedes agregar ${Math.max(0, limit - current.length)}.`, current, [], createdImageIds)
    }

    const errors: string[] = []
    let position = current.reduce((max, image) => Math.max(max, image.position), -1) + 1
    let hasCover = current.length > 0

    for (const [index, upload] of inputs.entries()) {
      if (!upload) continue
      const stored = await storeUploadedImage({
        image: upload,
        baseName: `img-${entityType.toLowerCase()}-${entityId}`,
        imageDir: this.imageDir,
        maxBytes: this.maxBytes
      })

      if (!stored.ok) {
        errors.push(stored.message)
        continue
      }
      try {
        const created = await this.repository.add(entityType, entityId, stored.fileName, position, !hasCover)

        createdImageIds[index] = created.imageId
        position += 1
        hasCover = true
      } catch {
        await removeFileQuietly(stored.filePath)
        errors.push('No se pudo registrar una imagen.')
      }
    }

    const images = await this.syncCover(entityType, entityId)
    const saved = images.length - current.length

    if (saved === 0) return fail(errors[0] ?? 'No se pudo guardar ninguna imagen.', images, errors, createdImageIds)

    return errors.length > 0
      ? ok(`Se guardaron ${saved} de ${files.length} imágenes.`, images, errors, createdImageIds)
      : ok(saved === 1 ? 'Imagen agregada.' : `${saved} imágenes agregadas.`, images, [], createdImageIds)
  }

  async remove (entityType: CatalogImageEntity, entityId: string, imageId: string): Promise<CatalogImagesResult> {
    const invalid = await this.guard(entityType, entityId)

    if (invalid) return fail(invalid)

    const current = await this.repository.list(entityType, entityId)
    const target = current.find(image => image.imageId === imageId)

    if (!target) return fail('La imagen no existe.', current)

    await this.repository.remove(imageId)
    const images = await this.syncCover(entityType, entityId)

    await this.deleteFileIfUnused(target, images)

    return ok('Imagen eliminada.', images)
  }

  async reorder (entityType: CatalogImageEntity, entityId: string, orderedIds: string[]): Promise<CatalogImagesResult> {
    const invalid = await this.guard(entityType, entityId)

    if (invalid) return fail(invalid)

    const current = await this.repository.list(entityType, entityId)
    const known = new Set(current.map(image => image.imageId))
    const ids = Array.isArray(orderedIds) ? orderedIds : []

    if (ids.length !== current.length || new Set(ids).size !== ids.length || !ids.every(id => known.has(id))) {
      return fail('El nuevo orden no coincide con las imágenes actuales.', current)
    }

    await this.repository.setPositions(entityType, entityId, ids)

    return ok('Orden actualizado.', await this.syncCover(entityType, entityId))
  }

  async setCover (entityType: CatalogImageEntity, entityId: string, imageId: string): Promise<CatalogImagesResult> {
    const invalid = await this.guard(entityType, entityId)

    if (invalid) return fail(invalid)

    const current = await this.repository.list(entityType, entityId)

    if (!current.some(image => image.imageId === imageId)) return fail('La imagen no existe.', current)

    await this.repository.setCover(entityType, entityId, imageId)

    return ok('Portada actualizada.', await this.syncCover(entityType, entityId))
  }

  /**
   * Single-image API (legacy mutations): replaces the cover's file, or adds the
   * image as cover when the item has none. Returns the new cover file name.
   */
  async replaceCover (entityType: CatalogImageEntity, entityId: string, upload: unknown): Promise<{ success: boolean, message: string, fileName: string | null }> {
    const invalid = await this.guard(entityType, entityId)

    if (invalid) return { success: false, message: invalid, fileName: null }

    const current = await this.repository.list(entityType, entityId)
    const cover = pickCover(current)

    if (!cover) {
      const added = await this.add(entityType, entityId, [upload])

      return { success: added.success, message: added.message, fileName: pickCover(added.data)?.fileName ?? null }
    }

    const stored = await storeUploadedImage({
      image: upload,
      baseName: `img-${entityType.toLowerCase()}-${entityId}`,
      imageDir: this.imageDir,
      maxBytes: this.maxBytes
    })

    if (!stored.ok) return { success: false, message: stored.message, fileName: null }

    let replaced = false

    try {
      replaced = await this.repository.replaceFile(cover.imageId, stored.fileName)
    } catch {
      replaced = false
    }
    if (!replaced) {
      // Failed, or the cover was removed meanwhile: never leave an orphan file.
      await removeFileQuietly(stored.filePath)

      return { success: false, message: 'No se pudo guardar la imagen. Intenta de nuevo.', fileName: null }
    }
    const images = await this.syncCover(entityType, entityId)

    await this.deleteFileIfUnused(cover, images)

    return { success: true, message: 'Imagen actualizada.', fileName: stored.fileName }
  }

  /**
   * Single-image API: removes the cover (the next image becomes the cover).
   * Returns the new cover file name (null when no image is left).
   */
  async removeCover (entityType: CatalogImageEntity, entityId: string): Promise<{ success: boolean, message: string, fileName: string | null }> {
    const invalid = await this.guard(entityType, entityId)

    if (invalid) return { success: false, message: invalid, fileName: null }

    const cover = pickCover(await this.repository.list(entityType, entityId))

    if (!cover) return { success: true, message: 'No tiene imagen.', fileName: null }
    const result = await this.remove(entityType, entityId, cover.imageId)

    return { success: result.success, message: result.message, fileName: pickCover(result.data)?.fileName ?? null }
  }
}
