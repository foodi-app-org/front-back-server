/** @jest-environment node */
import type { GraphQLContext } from '@shared/types/context'

jest.mock('../../../main/factories/table-sessions.factory', () => ({ TableSessionsFactory: jest.fn() }))
jest.mock('../../../infrastructure/print/table-ticket.printer', () => ({ printTableTicket: jest.fn() }))
jest.mock('../../../infrastructure/queries/session-products', () => ({ sessionProductLoader: jest.fn() }))
jest.mock('@shared/utils/logger.utils', () => ({ ...jest.requireActual('@shared/utils/logger.utils'), LogDanger: jest.fn() }))
jest.mock('@shared/infrastructure/authorization/access-resolver', () => ({
  ...jest.requireActual('@shared/infrastructure/authorization/access-resolver'),
  getMembership: jest.fn()
}))

import { getMembership } from '@shared/infrastructure/authorization/access-resolver'
import { fullPermissions } from '@shared/infrastructure/authorization/permission-catalog'
import { LogDanger } from '@shared/utils/logger.utils'

import { sessionProductLoader } from '../../../infrastructure/queries/session-products'
import { tableSessionsResolvers } from './table-sessions.resolver'

const { product, productCategory } = tableSessionsResolvers.TableSessionItem
const row = { pId: 'p1', pName: 'Café', categoryName: 'Bebidas' }
const load = jest.fn()
const context = () => ({ restaurant: 'store-1', User: { id: 'u1' } }) as unknown as GraphQLContext
const member = (permissions: Record<string, string[]>, isOwner = false) =>
  jest.mocked(getMembership).mockResolvedValue({ idStore: 'store-1', userId: 'u1', isOwner, eId: 'e1', role: { idRole: 'r', name: 'R' }, permissions } as never)

beforeEach(() => {
  jest.clearAllMocks()
  load.mockResolvedValue(row)
  jest.mocked(sessionProductLoader).mockReturnValue({ load })
})

describe('TableSessionItem.product / productCategory (catálogo de la línea)', () => {
  it('sin pId → null sin consultar', async () => {
    member({ products: ['read'] })
    await expect(product({ pId: null }, undefined, context())).resolves.toBeNull()
    expect(load).not.toHaveBeenCalled()
  })

  it('rol con solo tables.read → null y sin consultar la BD (no expone precios ni stock)', async () => {
    member({ tables: ['read'] })
    await expect(product({ pId: 'p1' }, undefined, context())).resolves.toBeNull()
    await expect(productCategory({ pId: 'p1' }, undefined, context())).resolves.toBeNull()
    expect(load).not.toHaveBeenCalled()
    expect(LogDanger).not.toHaveBeenCalled()
  })

  it('sin membresía en la tienda → null', async () => {
    jest.mocked(getMembership).mockResolvedValue(null)
    await expect(product({ pId: 'p1' }, undefined, context())).resolves.toBeNull()
    expect(load).not.toHaveBeenCalled()
    expect(LogDanger).not.toHaveBeenCalled()
  })

  it('error inesperado al evaluar el acceso → null con LogDanger (no rompe la cuenta)', async () => {
    jest.mocked(getMembership).mockRejectedValue(new Error('membership db down'))
    await expect(product({ pId: 'p1' }, undefined, context())).resolves.toBeNull()
    expect(load).not.toHaveBeenCalled()
    expect(LogDanger).toHaveBeenCalledWith(expect.stringContaining('membership db down'))
  })

  it.each([
    ['products.read', { products: ['read'] }],
    ['orders.create', { orders: ['create'] }],
    ['inventory.read', { inventory: ['read'] }]
  ])('con %s → fila del catálogo y categoría', async (_name, permissions) => {
    member({ tables: ['read'], ...permissions })
    await expect(product({ pId: 'p1' }, undefined, context())).resolves.toBe(row)
    await expect(productCategory({ pId: 'p1' }, undefined, context())).resolves.toBe('Bebidas')
    expect(load).toHaveBeenCalledWith('p1')
  })

  it('dueño (el resolver de acceso le da todos los permisos) → fila', async () => {
    member(fullPermissions() as Record<string, string[]>, true)
    await expect(product({ pId: 'p1' }, undefined, context())).resolves.toBe(row)
  })

  it('el loader falla → null y LogDanger', async () => {
    member({ products: ['read'] })
    load.mockRejectedValue(new Error('db down'))
    await expect(product({ pId: 'p1' }, undefined, context())).resolves.toBeNull()
    expect(LogDanger).toHaveBeenCalledWith(expect.stringContaining('db down'))
  })
})
