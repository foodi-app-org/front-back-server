/** @jest-environment node */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/** Categorías contra un comercio SQLite real: alta, edición con dos equipos, archivar, restaurar e imagen (y la imagen de un complemento). */
const STORE = 'categories-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })
const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'categories-it-'))
jest.mock('../../catalog_images/main/catalog-images.factory', () => ({
  // Servicio y repositorio reales; solo la carpeta es temporal.
  CatalogImagesServiceFactory: (idStore: string) => {
    const { CatalogImagesService } = jest.requireActual('../../catalog_images/application/catalog-images.service')
    const { SequelizeCatalogImageRepository } = jest.requireActual('../../catalog_images/infrastructure/repositories/sequelize-catalog-image.repository')
    const { getTenantName } = jest.requireActual('@shared/utils/tenant.utils')
    return new CatalogImagesService(new SequelizeCatalogImageRepository(getTenantName(idStore), idStore), mockDir)
  }
}))

jest.setTimeout(120_000)

type Answer = { success: boolean, message: string, data?: { carProId?: string, ProImage?: string | null, extraImage?: string | null } | null }

describe('Categorías — integración SQLite', () => {
  let resolvers: Record<string, (...args: unknown[]) => Promise<Answer>>
  let extras: typeof resolvers
  const context = { restaurant: STORE, User: { id: 'owner-1', restaurant: { idStore: STORE } }, access: { idStore: STORE, isOwner: true, permissions: { settings: ['update'] } } }
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const query = async <T = Record<string, unknown>>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> =>
    (await sandbox.db.connect().query(sql, { replacements }))[0] as T[]
  const create = async (pName: unknown, ProDescription: unknown = '') => await resolvers.updatedProducts({}, { input: { pName, ProDescription } }, context)
  const edit = async (args: Record<string, unknown>) => await resolvers.editOneCategoryProduct({}, { carProId: 'cat-1', ...args }, context)
  const rows = async () => await query(`SELECT "pName","ProDescription","taxCode","pState" FROM ${table('category_products')} ORDER BY "pName"`)
  const base = { pName: 'Bebidas', ProDescription: 'Frías', taxCode: null, pState: 1 }

  beforeAll(async () => {
    await sandbox.setup()
    const find = (module: Record<string, unknown>, name: string) => Object.values(module as Record<string, { Mutation?: Record<string, unknown> }>).find(item => item?.Mutation?.[name])?.Mutation as typeof resolvers
    resolvers = find(await import('../interfaces/graphql/resolvers/category_products.resolver'), 'editOneCategoryProduct')
    extras = find(await import('../../product_extra/interfaces/graphql/resolvers/product-extra.resolver'), 'removeImageExtraProduct')
  })
  afterAll(async () => { await sandbox.teardown(); fs.rmSync(mockDir, { recursive: true, force: true }) })
  beforeEach(async () => {
    for (const name of ['catalog_images', 'products_extras', 'product_models', 'category_products']) await query(`DELETE FROM ${table(name)}`)
    await sandbox.db.models.CategoryProduct.schema(sandbox.db.tenant).create({ carProId: 'cat-1', idStore: STORE, pName: 'Bebidas', ProDescription: 'Frías', pState: 1 } as never)
  })

  describe('crear', () => {
    it('guarda el nombre limpio, la descripción y queda activa', async () => {
      const answer = await create('  Postres   fríos ', ' Del día ')
      expect(answer).toMatchObject({ success: true, data: { carProId: expect.any(String) } })
      expect(await rows()).toEqual([base, { pName: 'Postres fríos', ProDescription: 'Del día', taxCode: null, pState: 1 }])
    })

    it.each([['sin nombre', undefined, ''], ['un nombre de una letra', 'P', ''], ['un nombre de 121 letras', 'x'.repeat(121), ''], ['una descripción de 1001 letras', 'Postres', 'x'.repeat(1001)], ['un nombre que no es texto', 5, '']])(
      'con %s no crea nada', async (_name, pName, description) => {
        expect(await create(pName, description)).toMatchObject({ success: false })
        expect(await rows()).toEqual([base])
      })

    it('dos envíos a la vez crean una sola categoría', async () => {
      const answers = await Promise.all([create('Postres'), create('Postres'), create('Postres')])
      expect(answers.filter(answer => answer.success)).toHaveLength(1)
      expect(answers.filter(answer => !answer.success).map(answer => answer.message)).toEqual(Array(2).fill('Ya existe una categoría con este nombre.'))
      expect((await rows()).map(row => row.pName)).toEqual(['Bebidas', 'Postres'])
    })
  })

  describe('dos personas con la misma categoría', () => {
    const read = { pName: 'Bebidas', ProDescription: 'Frías', taxCode: null }

    it('el segundo guardado sobre el mismo campo se rechaza con el nombre actual y no pisa nada', async () => {
      expect(await edit({ pName: 'Refrescos', ProDescription: 'Frías', expected: read })).toMatchObject({ success: true })
      const second = await edit({ pName: 'Jugos', ProDescription: 'Naturales', expected: read })
      expect(second).toMatchObject({ success: false })
      expect(second.message).toContain('ahora es «Refrescos»')
      expect(await rows()).toEqual([{ ...base, pName: 'Refrescos' }])
    })

    it('campos distintos conviven: quien cambia la descripción no devuelve el nombre viejo', async () => {
      await edit({ pName: 'Refrescos', ProDescription: 'Frías', expected: read })
      expect(await edit({ pName: 'Bebidas', ProDescription: 'Con y sin gas', expected: read })).toMatchObject({ success: true })
      expect(await rows()).toEqual([{ ...base, pName: 'Refrescos', ProDescription: 'Con y sin gas' }])
    })

    it('el impuesto que otra persona cambió tampoco se pisa', async () => {
      const [first, other] = (await import('@modules/taxes/domain/tax-catalog')).TAX_CODES
      expect(await edit({ pName: 'Bebidas', ProDescription: 'Frías', taxCode: first, expected: read })).toMatchObject({ success: true })
      expect(await edit({ pName: 'Bebidas', ProDescription: 'Frías', taxCode: other, expected: read })).toMatchObject({ success: false })
      expect(await rows()).toEqual([{ ...base, taxCode: first }])
    })

    it('repetir lo ya guardado o no cambiar nada no choca; una categoría que no existe sí', async () => {
      for (const _attempt of [1, 2]) expect(await edit({ pName: 'Refrescos', ProDescription: '', expected: read })).toMatchObject({ success: true })
      expect(await edit({ pName: 'Refrescos', ProDescription: '', expected: { pName: 'Refrescos', ProDescription: '' } })).toMatchObject({ success: true })
      expect(await rows()).toEqual([{ ...base, pName: 'Refrescos', ProDescription: '' }])
      expect(await edit({ carProId: 'no-existe', pName: 'Otra', expected: read })).toMatchObject({ success: false, message: 'La categoría no existe.' })
    })

    it('una descripción vacía guardada como nula cuenta como la que se leyó', async () => {
      await query(`UPDATE ${table('category_products')} SET "ProDescription"=NULL`)
      expect(await edit({ pName: 'Bebidas', ProDescription: 'Nueva', expected: { pName: 'Bebidas', ProDescription: '' } })).toMatchObject({ success: true })
      expect(await rows()).toEqual([{ ...base, ProDescription: 'Nueva' }])
    })

    it('archivarla mientras otra persona la renombra conserva los dos cambios', async () => {
      const answers = await Promise.all([resolvers.archiveCategoryProduct({}, { carProId: 'cat-1' }, context), edit({ pName: 'Refrescos', ProDescription: 'Frías', expected: read })])
      expect(answers.map(answer => answer.success)).toEqual([true, true])
      expect(await rows()).toEqual([{ ...base, pName: 'Refrescos', pState: -1 }])
    })
  })

  describe('imagen', () => {
    const image = (bytes: string, mimetype = 'image/webp') => Promise.resolve({ filename: 'x.webp', mimetype, encoding: '7bit', createReadStream: () => Readable.from([Buffer.from(bytes)]) })
    const set = async (bytes: string, carProId = 'cat-1', mimetype?: string) => await resolvers.setImageCategoryProduct({}, { input: { carProId, image: image(bytes, mimetype) } }, context)
    const quit = async (carProId = 'cat-1') => await resolvers.removeImageCategoryProduct({}, { carProId }, context)
    const cover = async () => (await query<{ ProImage: string | null }>(`SELECT "ProImage" FROM ${table('category_products')} WHERE "carProId"='cat-1'`))[0].ProImage
    const files = () => fs.readdirSync(mockDir).map(name => fs.readFileSync(path.join(mockDir, name), 'utf8'))
    beforeEach(() => { for (const name of fs.readdirSync(mockDir)) fs.rmSync(path.join(mockDir, name)) })

    it('repetir la misma imagen deja una sola y sin archivos sueltos', async () => {
      for (const _attempt of [1, 2]) expect(await set('foto')).toMatchObject({ success: true })
      expect(files()).toEqual(['foto'])
      expect(path.basename(String(await cover()))).toBe(fs.readdirSync(mockDir)[0])
      expect(await query(`SELECT "imageId" FROM ${table('catalog_images')}`)).toHaveLength(1)
    })

    it('quitarla la borra; repetir responde que no hay y volver a subirla la recupera', async () => {
      await set('foto')
      expect(await quit()).toMatchObject({ success: true, data: { ProImage: null } })
      expect([await cover(), files()]).toEqual([null, []])
      expect(await quit()).toMatchObject({ success: true, message: 'No tiene imagen.' })
      expect(await set('foto')).toMatchObject({ success: true })
      expect(files()).toEqual(['foto'])
    })

    it('quitar la de una categoría que no existe no borra la de otra', async () => {
      await set('foto')
      await quit('no-existe')
      await quit('')
      expect(files()).toEqual(['foto'])
      expect(await cover()).not.toBeNull()
    })

    it('complemento: quitar su imagen no toca la de la categoría; repetir y un complemento ajeno no cambian nada', async () => {
      const { models, tenant } = sandbox.db
      await models.Product.schema(tenant).create({ pId: 'pizza', idStore: STORE, pName: 'Pizza', pCode: 'P', pState: 1, ProPrice: 1000, stock: 0, manageStock: false } as never)
      await models.ProductExtra.schema(tenant).create({ exPid: 'queso', idStore: STORE, extraName: 'Queso', extraPrice: 1, stock: 0, manageStock: false, exState: 1, pId: 'pizza' } as never)
      const extraImage = async () => (await query<{ extraImage: string | null }>(`SELECT "extraImage" FROM ${table('products_extras')}`))[0].extraImage
      const setExtra = async () => await extras.setImageExtraProduct({}, { input: { exPid: 'queso', image: image('queso') } }, context)
      await set('foto')
      expect(await setExtra()).toMatchObject({ success: true })
      await extras.removeImageExtraProduct({}, { exPid: 'no-existe' }, context)
      expect(await extraImage()).not.toBeNull()
      for (const _attempt of [1, 2]) {
        expect(await extras.removeImageExtraProduct({}, { exPid: 'queso' }, context)).toMatchObject({ success: true, data: { extraImage: null } })
        expect([await extraImage(), files()]).toEqual([null, ['foto']])
      }
      await setExtra()
      expect(files().sort()).toEqual(['foto', 'queso'])
    })
  })
})
