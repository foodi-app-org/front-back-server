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

    it('si el nombre lo tiene una archivada dice dónde está, también cuando se archivó justo antes de guardar', async () => {
      await resolvers.archiveCategoryProduct({}, { carProId: 'cat-1' }, context)
      const message = 'Ya existe una categoría archivada con este nombre. Restáurala desde «Archivadas» o usa otro nombre.'

      expect(await create('Bebidas')).toMatchObject({ success: false, message })
      const { SequelizeCategoryProductRepository } = await import('../infrastructure/repositories/sequelize-category-products.controller.repository')

      await expect(new SequelizeCategoryProductRepository(sandbox.db.tenant).create({ idStore: STORE, pName: 'Bebidas', pState: 1 } as never)).rejects.toThrow(message)
      expect(await rows()).toEqual([{ ...base, pState: -1 }])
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

  describe('listado paginado', () => {
    type Page = { data: Array<{ pName: string, pState: number, productCount: number }>, pagination: { totalRecords: number, totalPages: number }, stateCounts: Record<string, number> }
    let list: (args?: Record<string, unknown>) => Promise<Page>
    const names = async (args?: Record<string, unknown>) => (await list(args)).data.map(row => row.pName)

    beforeAll(async () => {
      const { categoryProductResolvers } = await import('../interfaces/graphql/resolvers/category_products.resolver')

      list = async (args = {}) => await categoryProductResolvers.Query.catProductsPaginated({}, args as never, context as never) as unknown as Page
    })
    beforeEach(async () => {
      const day = (value: number) => new Date(Date.UTC(2026, 0, value))

      await sandbox.db.models.CategoryProduct.schema(sandbox.db.tenant).bulkCreate(([
        ['cafe', 'Café', 'Molido', 1, 2], ['arabe', 'Árabe', null, 0, 3], ['nuez', 'Nuez', '100% natural', 1, 4],
        ['noqui', 'Ñoquis', null, null, 5], ['zumo', 'zumos', null, 1, 6], ['vieja', 'Archivada', null, -1, 7]
      ] as const).map(([carProId, pName, ProDescription, pState, at]) => ({ carProId, idStore: STORE, pName, ProDescription, pState, createdAt: day(at), updatedAt: day(20 - at) })) as never)
      await query(`UPDATE ${table('category_products')} SET "createdAt"='2026-01-01 00:00:00.000 +00:00', "updatedAt"='2026-01-01 00:00:00.000 +00:00' WHERE "carProId"='cat-1'`)
    })

    it('ordena toda la lista, no la página, y sin repetir ni saltar filas', async () => {
      const sort = [{ field: 'NAME', direction: 'ASC' }]
      const pages = await Promise.all([1, 2, 3].map(async page => await names({ page, max: 2, sort })))

      expect(pages).toEqual([['Árabe', 'Bebidas'], ['Café', 'Nuez'], ['Ñoquis', 'zumos']])
      expect((await names({ sort: [{ field: 'NAME', direction: 'DESC' }] }))[0]).toBe('zumos')
    })

    it('con todo empatado manda el id: ninguna fila se repite ni falta entre páginas', async () => {
      await query(`UPDATE ${table('category_products')} SET "pState"=1, "createdAt"='2026-01-01 00:00:00.000 +00:00' WHERE "carProId"<>'vieja'`)
      for (const sort of [undefined, [{ field: 'STATE', direction: 'ASC' }], [{ field: 'CREATED', direction: 'ASC' }]]) {
        const pages = await Promise.all([1, 2, 3].map(async page => await names({ page, max: 2, sort })))

        expect(pages).toEqual([['zumos', 'Nuez'], ['Ñoquis', 'Bebidas'], ['Café', 'Árabe']])
      }
    })

    it('sin orden van primero las más recientes; con varios criterios manda el primero', async () => {
      expect((await names())[0]).toBe('zumos')
      expect(await names({ sort: [{ field: 'STATE', direction: 'ASC' }, { field: 'NAME', direction: 'ASC' }] }))
        .toEqual(['Árabe', 'Ñoquis', 'Bebidas', 'Café', 'Nuez', 'zumos'])
      expect((await names({ sort: [{ field: 'UPDATED', direction: 'DESC' }] }))[0]).toBe('Café')
    })

    it('las fechas en texto y en milisegundos se ordenan en la misma línea de tiempo', async () => {
      await query(`UPDATE ${table('category_products')} SET "createdAt"='2026-01-05 12:00:00.000 +00:00' WHERE "carProId"='cafe'`)
      await query(`UPDATE ${table('category_products')} SET "createdAt"=${Date.UTC(2026, 0, 6)} WHERE "carProId"='zumo'`)
      expect((await names()).slice(0, 3)).toEqual(['zumos', 'Café', 'Ñoquis'])
    })

    // Se mira el modelo y no la fila: el driver de SQLite no reconoce la clase Date de Jest al enlazarla.
    it('cada escritura toma su propia hora, no la del arranque del servidor', () => {
      const before = Date.now()
      const row = sandbox.db.models.CategoryProduct.build({ idStore: STORE, pName: 'Nueva' })

      expect(Number(row.get('createdAt'))).toBeGreaterThanOrEqual(before)
      expect(Number(row.get('updatedAt'))).toBeGreaterThanOrEqual(before)
    })

    it('busca sin mayúsculas ni tildes, en nombre y descripción, y trata % y _ como texto', async () => {
      expect(await names({ search: ' CAFE ' })).toEqual(['Café'])
      expect(await names({ search: 'árabe' })).toEqual(['Árabe'])
      expect(await names({ search: 'ñoq' })).toEqual(['Ñoquis'])
      expect(await names({ search: 'molido' })).toEqual(['Café'])
      expect(await names({ search: '%' })).toEqual(['Nuez'])
      expect(await names({ search: '_' })).toEqual([])
      expect(await names({ search: '\'; DROP' })).toEqual([])
    })

    it('encuentra letras de otros idiomas con o sin su marca, y lo que no conoce se compara tal cual', async () => {
      const added = ['Açaí', 'Crème brûlée', 'À LA CARTE', 'Pão e Maçã', 'Ångström', 'Kőszeg', 'Dos * [uno]?']

      for (const pName of added) await create(pName)
      for (const pName of added) expect(await names({ search: pName })).toEqual([pName])
      expect(await names({ search: 'acai' })).toEqual(['Açaí'])
      expect(await names({ search: 'CREME BRULEE' })).toEqual(['Crème brûlée'])
      expect(await names({ search: 'à la' })).toEqual(['À LA CARTE'])
      expect(await names({ search: 'Crème'.normalize('NFD') })).toEqual(['Crème brûlée'])
      expect(await names({ search: 'cäfè' })).toEqual(['Café'])
      for (const text of ['*', '?', '[', ']']) expect(await names({ search: text })).toEqual(['Dos * [uno]?'])
      expect(await names({ search: 'a'.repeat(5000) })).toEqual([])
    })

    it('los contadores son del comercio aunque haya búsqueda, y una fila sin estado cuenta y se filtra como inactiva', async () => {
      const page = await list({ search: 'cafe', pState: 1 })

      expect(page.pagination.totalRecords).toBe(1)
      expect(page.stateCounts).toEqual({ total: 6, active: 4, inactive: 2, archived: 1 })
      expect(await names({ pState: 0, sort: [{ field: 'NAME', direction: 'ASC' }] })).toEqual(['Árabe', 'Ñoquis'])
      expect(await names({ pState: -1 })).toEqual(['Archivada'])
    })

    it('cuenta los productos activos de la página en una sola consulta', async () => {
      const { models, tenant, connect } = sandbox.db

      for (const [pId, carProId, pState] of [['p1', 'cafe', 1], ['p2', 'cafe', 1], ['p3', 'cafe', 0], ['p4', 'nuez', 1]] as const) {
        await models.Product.schema(tenant).create({ pId, idStore: STORE, pName: pId, pCode: pId, pState, ProPrice: 1000, stock: 0, manageStock: false, carProId } as never)
      }
      const statements: string[] = []
      const { options } = connect()
      const previous = options.logging

      options.logging = (sql: string) => { statements.push(sql) }
      const page = await list().finally(() => { options.logging = previous })

      expect(Object.fromEntries(page.data.map(row => [row.pName, row.productCount]))).toEqual({ Café: 2, Nuez: 1, Bebidas: 0, Árabe: 0, Ñoquis: 0, zumos: 0 })
      expect(statements.filter(sql => sql.includes('product_models'))).toHaveLength(1)
      expect(statements).toHaveLength(4)
    })

    it('el modo cursor conserva los filtros y responde la misma forma', async () => {
      const page = await list({ mode: 'cursor', max: 2, search: 'cafe' })

      expect(page.data.map(row => [row.pName, row.productCount])).toEqual([['Café', 0]])
      expect(page.stateCounts.total).toBe(6)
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
