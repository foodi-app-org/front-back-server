/** @jest-environment node */
const remove = jest.fn()
const deleted = jest.fn()

jest.mock('../../../main/factories/product-extra-services.factory', () => ({
  ProductExtraServicesTenantFactory: () => ({ delete: { execute: remove }, getDeletedByProductId: { execute: deleted } })
}))

import * as relay from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'

import { productExtraResolvers } from './product-extra.resolver'

const context = { restaurant: 'store-1', User: { id: 'u-1' } } as never
const deleteExtraProduct = productExtraResolvers.Mutation.deleteExtraProduct as unknown as (...args: unknown[]) => Promise<unknown>

describe('deleteExtraProduct: aviso REMOVED en tiempo real', () => {
  let publish: jest.SpyInstance

  beforeEach(() => {
    publish = jest.spyOn(relay, 'publishInventoryRemoval').mockImplementation(() => undefined)
    remove.mockReset().mockResolvedValue({ success: true, message: 'ok', data: null })
  })
  afterEach(() => { publish.mockRestore() })

  it('state 1 (eliminar) emite', async () => {
    await deleteExtraProduct({}, { id: 'ex-1', state: 1 }, context)
    expect(remove).toHaveBeenCalledWith({ id: 'ex-1', state: 1 })
    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledWith('store-1', [{ unitType: 'EXTRA', unitId: 'ex-1' }])
  })

  it('state 0 (restaurar) no emite', async () => {
    await deleteExtraProduct({}, { id: 'ex-1', state: 0 }, context)
    expect(remove).toHaveBeenCalledTimes(1)
    expect(publish).not.toHaveBeenCalled()
  })

  it('un fallo no emite', async () => {
    remove.mockResolvedValue({ success: false, message: 'No existe el producto', data: null })
    await deleteExtraProduct({}, { id: 'ex-1', state: 1 }, context)
    remove.mockRejectedValue(new Error('boom'))
    await expect(deleteExtraProduct({}, { id: 'ex-1', state: 1 }, context)).resolves.toMatchObject({ success: false })
    expect(publish).not.toHaveBeenCalled()
  })
})

describe('ExtProductFoodsDeleted', () => {
  const query = productExtraResolvers.Query.ExtProductFoodsDeleted as unknown as (...args: unknown[]) => Promise<unknown>

  it('devuelve los extras eliminados del producto pedido', async () => {
    deleted.mockReset().mockResolvedValue({ success: true, message: 'ok', data: [{ exPid: 'ex-1' }] })
    expect(await query({}, { pId: 'p1' }, context)).toEqual([{ exPid: 'ex-1' }])
    expect(deleted).toHaveBeenCalledWith('p1')
  })

  it('sin datos devuelve una lista vacía; con un fallo, null', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    deleted.mockReset().mockResolvedValue({ success: true, message: 'ok', data: null })
    expect(await query({}, { pId: 'p1' }, context)).toEqual([])
    deleted.mockResolvedValue({ success: false, message: 'boom', data: [] })
    expect(await query({}, { pId: 'p1' }, context)).toBeNull()
    deleted.mockRejectedValue(new Error('boom'))
    expect(await query({}, { pId: 'p1' }, context)).toBeNull()
  })
})
