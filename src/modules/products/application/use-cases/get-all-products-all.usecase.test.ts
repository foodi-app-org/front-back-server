import { ProductPagination } from '../../domain/entities/products.entity'
import { ALL_PRODUCT_LIST_METRICS, ProductListMetrics, ProductRepository } from '../../domain/repositories/products.repository'
import { GetAllProductsAllUseCase } from './get-all-products-all.usecase'

const page = (rows: Array<Record<string, unknown>>) =>
  ({ success: true, message: 'ok', data: rows, pagination: {} }) as unknown as ProductPagination

const buildRepo = (overrides: Partial<ProductRepository>) =>
  ({ getAll: jest.fn(), ...overrides }) as unknown as ProductRepository

describe('GetAllProductsAllUseCase', () => {
  it('adjunta vendidas, adicionales y disponibilidad con una sola llamada por página', async () => {
    const availability = [{ pId: 'p1', dayAvailable: 1, startDate: '08:00', endDate: '12:00' }]
    const metrics = new Map<string, ProductListMetrics>([
      ['p1', { totalSold: 7, extrasCount: 2, availability: availability as never }]
    ])
    const getListMetrics = jest.fn().mockResolvedValue(metrics)
    const instanceRow = { dataValues: { pId: 'p1' } } as Record<string, unknown>
    const plainRow = { pId: 'p2' } as Record<string, unknown>
    const repo = buildRepo({ getAll: jest.fn().mockResolvedValue(page([instanceRow, plainRow])), getListMetrics })

    const result = await new GetAllProductsAllUseCase(repo).execute('store', { page: 1, max: 20 })

    expect(getListMetrics).toHaveBeenCalledTimes(1)
    expect(getListMetrics).toHaveBeenCalledWith(['p1', 'p2'], ALL_PRODUCT_LIST_METRICS, 'store')
    const [first, second] = (result?.data ?? []) as unknown as Array<Record<string, unknown>>
    expect(first.totalSold).toBe(7)
    expect(first.extrasCount).toBe(2)
    expect(first.getAllAvailableProduct).toEqual(availability)
    expect(second.totalSold).toBeUndefined()
  })

  it('devuelve el listado aunque fallen las métricas', async () => {
    const rows = [{ pId: 'p1' }]
    const repo = buildRepo({
      getAll: jest.fn().mockResolvedValue(page(rows)),
      getListMetrics: jest.fn().mockRejectedValue(new Error('db down'))
    })
    jest.spyOn(console, 'error').mockImplementation(() => undefined)

    const result = await new GetAllProductsAllUseCase(repo).execute('store', { page: 1, max: 20 })

    expect(result?.data).toHaveLength(1)
    expect((result?.data?.[0] as unknown as Record<string, unknown>).totalSold).toBeUndefined()
  })

  it('no consulta métricas si la página está vacía', async () => {
    const getListMetrics = jest.fn()
    const repo = buildRepo({ getAll: jest.fn().mockResolvedValue(page([])), getListMetrics })

    await new GetAllProductsAllUseCase(repo).execute('store', { page: 1, max: 20 })

    expect(getListMetrics).not.toHaveBeenCalled()
  })
  it('no consulta métricas si el cliente no pidió ninguna', async () => {
    const getListMetrics = jest.fn()
    const repo = buildRepo({ getAll: jest.fn().mockResolvedValue(page([{ pId: 'p1' }])), getListMetrics })

    const result = await new GetAllProductsAllUseCase(repo).execute(
      'store', { page: 1, max: 20 }, undefined, undefined,
      { sold: false, extras: false, availability: false }
    )

    expect(getListMetrics).not.toHaveBeenCalled()
    expect((result?.data?.[0] as unknown as Record<string, unknown>).totalSold).toBeUndefined()
  })

  it('solo pide y adjunta las métricas seleccionadas, acotadas por idStore', async () => {
    const metrics = new Map<string, ProductListMetrics>([
      ['p1', { totalSold: 4, extrasCount: 0, availability: [] }]
    ])
    const getListMetrics = jest.fn().mockResolvedValue(metrics)
    const repo = buildRepo({ getAll: jest.fn().mockResolvedValue(page([{ pId: 'p1' }])), getListMetrics })
    const selection = { sold: true, extras: false, availability: false }

    const result = await new GetAllProductsAllUseCase(repo).execute(
      'store-9', { page: 1, max: 20 }, undefined, undefined, selection
    )

    expect(getListMetrics).toHaveBeenCalledWith(['p1'], selection, 'store-9')
    const row = result?.data?.[0] as unknown as Record<string, unknown>
    expect(row.totalSold).toBe(4)
    expect(row).not.toHaveProperty('extrasCount')
    expect(row).not.toHaveProperty('getAllAvailableProduct')
  })
})
