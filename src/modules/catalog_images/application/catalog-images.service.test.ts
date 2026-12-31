/**
 * @jest-environment node
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { Readable } from 'stream'

import {
  CatalogImage,
  CatalogImageEntity,
  CatalogUnitRef
} from '../domain/catalog-image'
import { CatalogImageRepository } from '../infrastructure/repositories/sequelize-catalog-image.repository'
import { CatalogImagesService } from './catalog-images.service'

const ID = 'prod-1'
const upload = (bytes = 'img', mimetype = 'image/webp') =>
  Promise.resolve({ filename: '../x.webp', mimetype, encoding: '7bit', createReadStream: () => Readable.from([Buffer.from(bytes)]) })

/** In-memory repository mirroring the Sequelize one. */
class MemoryRepository implements CatalogImageRepository {
  images: CatalogImage[] = []

  covers = new Map<string, string | null>()

  exists = true

  private seq = 0

  async list (entityType: CatalogImageEntity, entityId: string) {
    return this.images
      .filter(image => image.entityType === entityType && image.entityId === entityId)
      .sort((a, b) => a.position - b.position)
      .map(image => ({ ...image }))
  }

  async add (entityType: CatalogImageEntity, entityId: string, fileName: string, position: number, isCover: boolean) {
    const image = { imageId: `img-${++this.seq}`, entityType, entityId, fileName, position, isCover }

    this.images.push(image)

    return { ...image }
  }

  async remove (imageId: string) { this.images = this.images.filter(image => image.imageId !== imageId) }

  async setPositions (_t: CatalogImageEntity, _e: string, ids: string[]) {
    ids.forEach((id, position) => { const image = this.images.find(i => i.imageId === id)

 if (image) image.position = position })
  }

  async setCover (entityType: CatalogImageEntity, entityId: string, imageId: string) {
    this.images.filter(i => i.entityType === entityType && i.entityId === entityId).forEach(i => { i.isCover = i.imageId === imageId })
  }

  async replaceFile (imageId: string, fileName: string) {
    const image = this.images.find(i => i.imageId === imageId)

    if (image) image.fileName = fileName

    return Boolean(image)
  }

  /** File names still used by sold products (orders). */
  soldFiles = new Set<string>()

  async isFileReferencedElsewhere (entityType: CatalogImageEntity, fileName: string) {
    return entityType === 'PRODUCT' && this.soldFiles.has(fileName)
  }

  async findUnitCards (productIds: string[], extraIds: string[]) {
    return [
      ...productIds.map(unitId => ({ unitType: 'PRODUCT' as const, unitId, image: `${unitId}.webp`, sku: `SKU-${unitId}` })),
      ...extraIds.map(unitId => ({ unitType: 'EXTRA' as const, unitId, image: null, sku: null }))
    ]
  }

  async entityExists () { return this.exists }

  async writeCover (entityType: CatalogImageEntity, entityId: string, fileName: string | null) {
    this.covers.set(`${entityType}:${entityId}`, fileName)
  }
}

describe('CatalogImagesService', () => {
  let dir: string
  let repo: MemoryRepository
  let service: CatalogImagesService

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-images-'))
    repo = new MemoryRepository()
    service = new CatalogImagesService(repo, dir)
  })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  it('adds several images, first one becomes the cover and is mirrored to the entity', async () => {
    const result = await service.add('PRODUCT', ID, [upload('a'), upload('b'), upload('c')])

    expect(result.success).toBe(true)
    expect(result.data).toHaveLength(3)
    expect(result.data.map(i => i.position)).toEqual([0, 1, 2])
    expect(result.data[0].isCover).toBe(true)
    expect(result.data.filter(i => i.isCover)).toHaveLength(1)
    expect(result.data.every(i => /^img-product-prod-1-\d+-[0-9a-f]{8}\.webp$/.test(i.fileName))).toBe(true)
    expect(repo.covers.get(`PRODUCT:${ID}`)).toBe(result.data[0].fileName)
    expect(fs.readdirSync(dir)).toHaveLength(3)
    expect(result.createdImageIds).toEqual(result.data.map(i => i.imageId))
  })

  it('enforces the per-entity limit without storing anything', async () => {
    await service.add('EXTRA', ID, [upload(), upload(), upload()])
    const result = await service.add('EXTRA', ID, [upload(), upload()])

    expect(result.success).toBe(false)
    expect(result.message).toMatch(/Máximo 4/)
    expect(fs.readdirSync(dir)).toHaveLength(3)
  })

  it('keeps valid files and reports the invalid ones', async () => {
    const result = await service.add('CATEGORY', ID, [upload('ok'), upload('<svg/>', 'image/svg+xml')])

    expect(result.success).toBe(true)
    expect(result.data).toHaveLength(1)
    expect(result.errors).toHaveLength(1)
    expect(result.createdImageIds).toEqual([result.data[0].imageId, null])
  })

  it('createdImageIds stays aligned with the uploaded files on partial errors', async () => {
    const result = await service.add('PRODUCT', ID, [upload('a'), upload('<svg/>', 'image/svg+xml'), upload('c')])

    expect(result.success).toBe(true)
    expect(result.errors).toHaveLength(1)
    const [first, failed, third] = result.createdImageIds

    expect(failed).toBeNull()
    expect(result.data.find(i => i.imageId === first)?.fileName).toMatch(/\.webp$/)
    expect(fs.readFileSync(path.join(dir, String(result.data.find(i => i.imageId === first)?.fileName)), 'utf8')).toBe('a')
    expect(fs.readFileSync(path.join(dir, String(result.data.find(i => i.imageId === third)?.fileName)), 'utf8')).toBe('c')
  })

  it('createdImageIds is all null when nothing was stored, and empty for other actions', async () => {
    const failed = await service.add('PRODUCT', ID, [upload('<svg/>', 'image/svg+xml'), upload('x', 'text/plain')])

    expect(failed.success).toBe(false)
    expect(failed.createdImageIds).toEqual([null, null])

    const { data } = await service.add('PRODUCT', ID, [upload('a'), upload('b')])

    expect((await service.setCover('PRODUCT', ID, data[1].imageId)).createdImageIds).toEqual([])
    expect((await service.reorder('PRODUCT', ID, [data[1].imageId, data[0].imageId])).createdImageIds).toEqual([])
    expect((await service.remove('PRODUCT', ID, data[0].imageId)).createdImageIds).toEqual([])
  })

  it('rejects unknown items and entity types', async () => {
    repo.exists = false
    expect((await service.add('PRODUCT', ID, [upload()])).message).toMatch(/no existe/)
    expect((await service.add('USER' as CatalogImageEntity, ID, [upload()])).success).toBe(false)
  })

  it('removing the cover promotes the next image and deletes the file', async () => {
    const { data } = await service.add('PRODUCT', ID, [upload('a'), upload('b')])
    const [cover, second] = data
    const result = await service.remove('PRODUCT', ID, cover.imageId)

    expect(result.data).toHaveLength(1)
    expect(result.data[0]).toMatchObject({ imageId: second.imageId, isCover: true })
    expect(repo.covers.get(`PRODUCT:${ID}`)).toBe(second.fileName)
    expect(fs.existsSync(path.join(dir, cover.fileName))).toBe(false)
  })

  it('removing the last image clears the entity image', async () => {
    const { data } = await service.add('CATEGORY', ID, [upload()])

    await service.remove('CATEGORY', ID, data[0].imageId)

    expect(repo.covers.get(`CATEGORY:${ID}`)).toBeNull()
  })

  it('removing the last image of a product restores the placeholder (complements keep NULL)', async () => {
    const product = await service.add('PRODUCT', ID, [upload()])

    await service.remove('PRODUCT', ID, product.data[0].imageId)
    expect(repo.covers.get(`PRODUCT:${ID}`)).toBe('/images/placeholder-image.webp')

    const extra = await service.add('EXTRA', ID, [upload()])

    await service.removeCover('EXTRA', ID)
    expect(repo.covers.get(`EXTRA:${ID}`)).toBeNull()
    expect(extra.success).toBe(true)
  })

  it('reorders only with a full permutation and keeps the flagged cover', async () => {
    const { data } = await service.add('PRODUCT', ID, [upload('a'), upload('b'), upload('c')])
    const ids = data.map(i => i.imageId)

    expect((await service.reorder('PRODUCT', ID, [ids[0]])).success).toBe(false)
    const result = await service.reorder('PRODUCT', ID, [ids[2], ids[0], ids[1]])

    expect(result.data.map(i => i.imageId)).toEqual([ids[2], ids[0], ids[1]])
    expect(result.data.find(i => i.isCover)?.imageId).toBe(ids[0])
  })

  it('sets the cover explicitly', async () => {
    const { data } = await service.add('PRODUCT', ID, [upload('a'), upload('b')])
    const result = await service.setCover('PRODUCT', ID, data[1].imageId)

    expect(result.data.find(i => i.isCover)?.imageId).toBe(data[1].imageId)
    expect(repo.covers.get(`PRODUCT:${ID}`)).toBe(data[1].fileName)
  })

  it('replaceCover swaps the cover file (single-image API) and removes the old file', async () => {
    const { data } = await service.add('EXTRA', ID, [upload('old'), upload('other')])
    const result = await service.replaceCover('EXTRA', ID, upload('new'))

    expect(result.success).toBe(true)
    expect(fs.existsSync(path.join(dir, data[0].fileName))).toBe(false)
    expect(fs.readFileSync(path.join(dir, String(result.fileName)), 'utf8')).toBe('new')
    expect(repo.covers.get(`EXTRA:${ID}`)).toBe(result.fileName)
    expect((await repo.list('EXTRA', ID))).toHaveLength(2)
  })

  it('keeps a replaced/removed cover file that sold products (orders) still use', async () => {
    const { data } = await service.add('PRODUCT', ID, [upload('sold'), upload('other')])

    repo.soldFiles.add(data[0].fileName)

    const replaced = await service.replaceCover('PRODUCT', ID, upload('new'))

    expect(replaced.success).toBe(true)
    expect(fs.existsSync(path.join(dir, data[0].fileName))).toBe(true)

    await service.remove('PRODUCT', ID, data[1].imageId)
    expect(fs.existsSync(path.join(dir, data[1].fileName))).toBe(false)
  })

  it('keeps the old file and still succeeds when the reference check fails', async () => {
    const { data } = await service.add('PRODUCT', ID, [upload('a'), upload('b'), upload('c')])

    repo.isFileReferencedElsewhere = async () => { throw new Error('relation "product_models_sold" does not exist') }

    const replaced = await service.replaceCover('PRODUCT', ID, upload('new'))

    expect(replaced.success).toBe(true)
    expect(fs.existsSync(path.join(dir, data[0].fileName))).toBe(true)

    const removed = await service.remove('PRODUCT', ID, data[2].imageId)

    expect(removed.success).toBe(true)
    expect(fs.existsSync(path.join(dir, data[2].fileName))).toBe(true)
  })

  it('replaceCover fails and removes the new file when the cover disappeared meanwhile', async () => {
    await service.add('EXTRA', ID, [upload('old')])
    repo.replaceFile = async () => false
    const before = fs.readdirSync(dir)
    const result = await service.replaceCover('EXTRA', ID, upload('new'))

    expect(result).toMatchObject({ success: false, fileName: null })
    expect(fs.readdirSync(dir)).toEqual(before)
  })

  it('removeCover returns the promoted cover file name (null when none is left)', async () => {
    const { data } = await service.add('EXTRA', ID, [upload('a'), upload('b')])

    expect(await service.removeCover('EXTRA', ID)).toMatchObject({ success: true, fileName: data[1].fileName })
    expect(await service.removeCover('EXTRA', ID)).toMatchObject({ success: true, fileName: null })
  })

  it('replaceCover adds the image as cover when there is none', async () => {
    const result = await service.replaceCover('CATEGORY', ID, upload('first'))

    expect(result.success).toBe(true)
    expect(await repo.list('CATEGORY', ID)).toHaveLength(1)
  })

  it('never deletes files that do not belong to the item', async () => {
    fs.writeFileSync(path.join(dir, 'database.sqlite'), 'db')
    repo.images.push({ imageId: 'legacy', entityType: 'PRODUCT', entityId: ID, fileName: 'database.sqlite', position: 0, isCover: true })
    await service.remove('PRODUCT', ID, 'legacy')

    expect(fs.existsSync(path.join(dir, 'database.sqlite'))).toBe(true)
  })
})

describe('CatalogImagesService.unitCards', () => {
  it('pide cada unidad una sola vez y separa productos de complementos', async () => {
    const repository = new MemoryRepository()
    const find = jest.spyOn(repository, 'findUnitCards')
    const cards = await new CatalogImagesService(repository).unitCards([
      { unitType: 'PRODUCT', unitId: 'a' }, { unitType: 'PRODUCT', unitId: 'a' }, { unitType: 'EXTRA', unitId: 'x' }
    ])

    expect(find).toHaveBeenCalledWith(['a'], ['x'])
    expect(cards).toHaveLength(2)
  })

  it('acepta 500 unidades y rechaza 501', async () => {
    const units = Array.from({ length: 501 }, (_, index) => ({ unitType: 'PRODUCT' as const, unitId: `p${index}` }))
    const service = new CatalogImagesService(new MemoryRepository())

    await expect(service.unitCards(units.slice(0, 500))).resolves.toHaveLength(500)
    await expect(service.unitCards(units)).rejects.toThrow('Máximo 500')
  })

  it('rechaza un tipo de unidad desconocido sin consultar', async () => {
    const repository = new MemoryRepository()
    const find = jest.spyOn(repository, 'findUnitCards')
    const units = [{ unitType: 'PRODUCT', unitId: 'a' }, { unitType: 'foo', unitId: 'b' }] as unknown as CatalogUnitRef[]

    await expect(new CatalogImagesService(repository).unitCards(units)).rejects.toThrow('Tipo de elemento no válido.')
    expect(find).not.toHaveBeenCalled()
  })
})
