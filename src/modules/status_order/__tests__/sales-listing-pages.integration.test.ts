/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Paginación por cursor del listado de ventas: las páginas, una tras otra, dan exactamente el
 * listado completo (sin huecos ni repetidos), en el mismo orden, y sin `first` nada cambia.
 */
const STORE = 'store-sales-pages-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-sales-pages' })

jest.setTimeout(180_000)

describe('getAllSalesStore por páginas — integración SQLite', () => {
  const list = (args: Record<string, unknown>) => {
    const { orderResolvers } = require('../interfaces/graphql/resolvers/order.resolver') as typeof import('../interfaces/graphql/resolvers/order.resolver')
    const context = { restaurant: STORE, User: { id: 'owner-sales-pages', restaurant: { idStore: STORE } } }

    return (orderResolvers.Query.getAllSalesStore as unknown as (p: unknown, a: unknown, c: unknown) => Promise<Array<{ pCodeRef: string }>>)(null, args, context)
  }
  const RANGE = { fromDate: '2027-03-01T00:00:00-05:00', toDate: '2027-03-31T23:59:59-05:00' }

  beforeAll(async () => {
    await sandbox.setup()
    const { models, tenant } = sandbox.db
    const statuses = await models.StatusOrderTypes.schema(tenant).findAll({ raw: true }) as Array<{ idStatus: string, priority: number }>
    const byPriority = [...statuses].sort((a, b) => a.priority - b.priority)
    const rows: Array<Record<string, unknown>> = []

    for (let i = 0; i < 57; i++) {
      // Varias ventas comparten el mismo instante para ejercitar el desempate por id.
      const at = new Date(Date.UTC(2027, 2, 10, 15, Math.floor(i / 3), 0))

      rows.push({
        stPId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, idStatus: byPriority[i % 3].idStatus, idStore: STORE, pSState: 1,
        shoppingCartRefCode: `C-${i}`, pCodeRef: `T-${String(i).padStart(4, '0')}`, totalProductsPrice: 1000 + i, netTotal: 1000 + i, channel: 0, createdAt: at, updatedAt: at
      })
    }
    const { seedSale } = require('./support/seed-sale') as typeof import('./support/seed-sale')

    for (const row of rows) {
      await seedSale(STORE, { saleId: String(row.stPId), pCodeRef: String(row.pCodeRef), idStatus: String(row.idStatus), createdAt: row.createdAt as Date,
        totalProductsPrice: Number(row.totalProductsPrice), netTotal: Number(row.netTotal), channel: 0 })
    }
  })
  afterAll(() => sandbox.teardown())

  it('sin first devuelve el rango con un tope (nunca el historial completo)', async () => {
    expect(await list(RANGE)).toHaveLength(57)
    const { GetAllByStatusTypeUseCase, MAX_PAGE_SIZE } = require('../application/use-cases/get-all-order-by-status-types.usecase') as typeof import('../application/use-cases/get-all-order-by-status-types.usecase')
    const getAllByStatusType = jest.fn().mockResolvedValue([])

    await new GetAllByStatusTypeUseCase({ getAllByStatusType } as never).execute({ ...RANGE })
    expect(getAllByStatusType).toHaveBeenCalledWith(expect.objectContaining({ first: MAX_PAGE_SIZE }))
  })

  it.each([1, 5, 10, 56, 57, 1000])('páginas de %i reconstruyen exactamente el listado completo', async size => {
    const full = (await list(RANGE)).map(row => row.pCodeRef)
    const paged: string[] = []
    let after: string | undefined

    for (let guard = 0; guard < 100; guard++) {
      const page = await list({ ...RANGE, first: size, ...(after ? { after } : {}) })

      expect(page.length).toBeLessThanOrEqual(size)
      paged.push(...page.map(row => row.pCodeRef))
      if (page.length < size) break
      after = page[page.length - 1].pCodeRef
    }
    expect(paged).toEqual(full)
    expect(new Set(paged).size).toBe(57)
  })

  it('rechaza tamaños inválidos y un cursor sin tamaño', async () => {
    await expect(list({ ...RANGE, first: 0 })).rejects.toThrow('INVALID_PAGE_SIZE')
    await expect(list({ ...RANGE, first: 1001 })).rejects.toThrow('INVALID_PAGE_SIZE')
    await expect(list({ ...RANGE, after: 'T-0001' })).rejects.toThrow('PAGE_SIZE_REQUIRED')
  })

  it('un cursor que no existe devuelve una página vacía, no el listado desde el principio', async () => {
    expect(await list({ ...RANGE, first: 10, after: 'T-no-existe' })).toEqual([])
  })
})
