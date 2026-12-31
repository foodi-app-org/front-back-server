const productFindAll = jest.fn()
const categoryFindAll = jest.fn()
const tagFindAll = jest.fn()

jest.mock('@shared/infrastructure/db/sequelize/orm/models', () => ({
  models: {
    Product: { schema: () => ({ findAll: (...args: unknown[]) => productFindAll(...args) }) },
    CategoryProduct: { schema: () => ({ findAll: (...args: unknown[]) => categoryFindAll(...args) }) },
    TagProduct: { schema: () => ({ findAll: (...args: unknown[]) => tagFindAll(...args) }) }
  }
}))

import { Op } from 'sequelize'

import {
 fetchSessionProducts, sessionProductLoader, type SessionProductRow
} from './session-products'

const row = (pId: string): SessionProductRow => ({ pId, pName: `P ${pId}`, categoryName: null })

describe('sessionProductLoader', () => {
  it('lee en un solo lote los productos pedidos en el mismo tick y reusa repetidos', async () => {
    const fetch = jest.fn(async (_store: string, ids: readonly string[]) => new Map(ids.map(id => [id, row(id)])))
    const loader = sessionProductLoader({}, 'store-1', fetch)
    const [a, b, again] = await Promise.all([loader.load('a'), loader.load('b'), loader.load('a')])

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0][1]).toEqual(['a', 'b'])
    expect([a?.pId, b?.pId, again?.pId]).toEqual(['a', 'b', 'a'])
  })

  it('un producto inexistente resuelve null', async () => {
    const loader = sessionProductLoader({}, 'store-1', async () => new Map())

    await expect(loader.load('x')).resolves.toBeNull()
  })

  it('un lote fallido no queda en caché', async () => {
    const fetch = jest.fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce(new Map([['a', row('a')]]))
    const loader = sessionProductLoader({}, 'store-1', fetch)

    await expect(loader.load('a')).rejects.toThrow('db down')
    await expect(loader.load('a')).resolves.toMatchObject({ pId: 'a' })
  })

  it('la caché es por request (contexto)', async () => {
    const context = {}

    expect(sessionProductLoader(context, 's')).toBe(sessionProductLoader(context, 's'))
    expect(sessionProductLoader({}, 's')).not.toBe(sessionProductLoader(context, 's'))
  })
})

describe('fetchSessionProducts', () => {
  beforeEach(() => { productFindAll.mockReset(); categoryFindAll.mockReset(); tagFindAll.mockReset() })

  it('sin ids no consulta la BD', async () => {
    await expect(fetchSessionProducts('store-1', [])).resolves.toEqual(new Map())
    expect(productFindAll).not.toHaveBeenCalled()
  })

  it('deduplica ids y adjunta categoría y tag en lote (una consulta por tabla)', async () => {
    productFindAll.mockResolvedValue([
      { pId: 'a', pName: 'A', carProId: 'c1', tgId: 't1' },
      { pId: 'b', pName: 'B', carProId: 'c1', tgId: 't1' },
      { pId: 'c', pName: 'C', carProId: null, tgId: null },
      { pId: 'd', pName: 'D', carProId: 'c-gone', tgId: 't-gone' }
    ])
    categoryFindAll.mockResolvedValue([{ carProId: 'c1', pName: 'Bebidas' }])
    tagFindAll.mockResolvedValue([{ tgId: 't1', nameTag: 'Picante', idStore: 'store-1', state: 1 }])

    const rows = await fetchSessionProducts('store-1', ['a', 'b', 'a', 'c', 'd'])

    expect(productFindAll).toHaveBeenCalledTimes(1)
    expect(productFindAll.mock.calls[0][0].where.pId[Op.in]).toEqual(['a', 'b', 'c', 'd'])
    expect(categoryFindAll).toHaveBeenCalledTimes(1)
    expect(categoryFindAll.mock.calls[0][0].where.carProId[Op.in]).toEqual(['c1', 'c-gone'])
    expect(tagFindAll).toHaveBeenCalledTimes(1)
    expect(tagFindAll.mock.calls[0][0].where).toEqual({ tgId: { [Op.in]: ['t1', 't-gone'] }, idStore: 'store-1' })
    expect(rows.get('a')).toMatchObject({ pId: 'a', carProId: 'c1', categoryName: 'Bebidas', getOneTags: { tgId: 't1', nameTag: 'Picante' } })
    expect(rows.get('b')?.getOneTags).toBe(rows.get('a')?.getOneTags)
    expect(rows.get('c')).toMatchObject({ carProId: null, categoryName: null, getOneTags: null })
    expect(rows.get('d')).toMatchObject({ categoryName: null, getOneTags: null })
  })

  it('sin categorías ni tags no consulta esas tablas', async () => {
    productFindAll.mockResolvedValue([{ pId: 'a', carProId: null, tgId: '' }])
    const rows = await fetchSessionProducts('store-1', ['a'])

    expect(categoryFindAll).not.toHaveBeenCalled()
    expect(tagFindAll).not.toHaveBeenCalled()
    expect(rows.get('a')).toMatchObject({ carProId: null, categoryName: null, getOneTags: null })
  })
})
