/** @jest-environment node */
const create = jest.fn()
const edit = jest.fn()
const updateStatus = jest.fn()
const findById = jest.fn()

jest.mock('../../../main/factories/products-services.factory', () => ({
  ProductServicesTenantFactory: () => ({
    create: { execute: create },
    edit: { execute: edit },
    updateStatusProduct: { execute: updateStatus },
    repository: { findById, findByProductAndStore: async () => null }
  }),
  ProductServicesPublicFactory: {}
}))

import * as relay from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'

import { productResolvers } from './products.resolver'

const context = {
  restaurant: 'store-1',
  User: { id: 'u-1' },
  access: { isOwner: true, permissions: { settings: ['update'], products: ['update', 'create'] } }
} as never
const Mutation = productResolvers.Mutation as unknown as Record<string, (...args: unknown[]) => Promise<any>>
const removal = (pId: string) => ['store-1', [{ unitType: 'PRODUCT', unitId: pId }]]
const editedWith = () => (edit.mock.calls[0] as unknown[])[0] as Record<string, unknown>

describe('resolver de productos: validación y avisos en tiempo real', () => {
  let publish: jest.SpyInstance

  beforeEach(() => {
    publish = jest.spyOn(relay, 'publishInventoryRemoval').mockImplementation(() => undefined)
    create.mockReset().mockResolvedValue({ success: true, message: 'ok', data: { pId: 'p-1' } })
    edit.mockReset().mockResolvedValue({ success: true, message: 'ok', data: {} })
    updateStatus.mockReset().mockResolvedValue({ success: true, message: 'ok', data: null })
    findById.mockReset().mockResolvedValue(null)
  })
  afterEach(() => { publish.mockRestore() })

  describe('editProductFoods', () => {
    it('precio negativo: success false con mensaje en español y sin llamar al caso de uso', async () => {
      const result = await Mutation.editProductFoods({}, { input: { pId: 'p-1', ProPrice: -1 } }, context)

      expect(result).toEqual({ success: false, message: 'El precio es menor al mínimo permitido.' })
      expect(edit).not.toHaveBeenCalled()
    })

    it('pState fuera de 1/0/-1 se rechaza', async () => {
      const result = await Mutation.editProductFoods({}, { input: { pId: 'p-1', pState: 5 } }, context)

      expect(result).toEqual({ success: false, message: 'El estado no es válido.' })
      expect(edit).not.toHaveBeenCalled()
      expect(publish).not.toHaveBeenCalled()
    })

    it('guarda lo validado: nombre recortado y montos a 2 decimales', async () => {
      await Mutation.editProductFoods({}, { input: { pId: 'p-1', pName: '  Combo  ', ProPrice: 10.999, ProDescuento: 5.554 } }, context)
      expect(editedWith()).toEqual({ pId: 'p-1', pName: 'Combo', ProPrice: 11, ProDescuento: 5.55 })
    })

    it('idStore y las fechas no llegan al caso de uso; los null enviados sí (taxCode null = heredar)', async () => {
      await Mutation.editProductFoods({}, {
        input: { pId: 'p-1', pName: 'Combo', idStore: 'otra-tienda', createdAt: '2020-01-01', updatedAt: '2020-01-01', taxCode: null, priceIncludesTax: null, itemType: null, ProDescription: null, carProId: 'cat-1' }
      }, { ...(context as object), access: { isOwner: true, permissions: { settings: ['update'] } } })
      const sent = editedWith()

      expect(sent).toEqual({ pId: 'p-1', pName: 'Combo', taxCode: null, priceIncludesTax: null, itemType: null, ProDescription: null, carProId: 'cat-1' })
      expect(Object.keys(sent)).not.toEqual(expect.arrayContaining(['idStore']))
    })

    it('no inyecta valores por defecto', async () => {
      await Mutation.editProductFoods({}, { input: { pId: 'p-1', pName: 'Combo' } }, context)
      expect(editedWith()).toEqual({ pId: 'p-1', pName: 'Combo' })
    })

    it('avisa si la edición deja el producto no activo; no si sigue activo, no envía pState o falla', async () => {
      await Mutation.editProductFoods({}, { input: { pId: 'p-1', pName: 'Combo', pState: 0 } }, context)
      expect(publish).toHaveBeenCalledTimes(1)
      expect(publish).toHaveBeenCalledWith(...removal('p-1'))

      publish.mockClear()
      await Mutation.editProductFoods({}, { input: { pId: 'p-1', pName: 'Combo', pState: 1 } }, context)
      await Mutation.editProductFoods({}, { input: { pId: 'p-1', pName: 'Combo' } }, context)
      edit.mockResolvedValue({ success: false, message: 'El producto no existe', data: null })
      await Mutation.editProductFoods({}, { input: { pId: 'p-1', pName: 'Combo', pState: 0 } }, context)
      expect(publish).not.toHaveBeenCalled()
    })
  })

  describe('updateProductFoods', () => {
    const valid = { pName: 'Arepa', ProPrice: 1000, carProId: 'cat-1' }

    it('con pId existente y activo emite REMOVED', async () => {
      findById.mockResolvedValue({ pId: 'p-1', pState: 1 })
      await Mutation.updateProductFoods({}, { input: { ...valid, pId: 'p-1' } }, context)
      expect(findById).toHaveBeenCalledWith('p-1')
      expect(publish).toHaveBeenCalledWith(...removal('p-1'))
    })

    it('producto nuevo (sin pId), pId no activo o fallo: no emite', async () => {
      await Mutation.updateProductFoods({}, { input: valid }, context)
      expect(findById).not.toHaveBeenCalled()
      await Mutation.updateProductFoods({}, { input: { ...valid, pId: 'p-2' } }, context)
      findById.mockResolvedValue({ pId: 'p-1', pState: 1 })
      create.mockResolvedValue({ success: false, message: 'x', data: null })
      await Mutation.updateProductFoods({}, { input: { ...valid, pId: 'p-1' } }, context)
      expect(publish).not.toHaveBeenCalled()
    })
  })

  describe('createKey del alta', () => {
    it('un UUID llega al caso de uso; otro valor se rechaza', async () => {
      const createKey = '3f0c7a52-6f0e-4a53-9d0b-0c2f7f4f9a11'

      await Mutation.updateProductFoods({}, { input: { pName: 'A', ProPrice: 1, createKey } }, context)
      expect((create.mock.calls[0] as unknown[])[0]).toMatchObject({ createKey })
      expect(await Mutation.updateProductFoods({}, { input: { pName: 'A', ProPrice: 1, createKey: 'x' } }, context)).toMatchObject({ success: false })
      expect(create).toHaveBeenCalledTimes(1)
    })
  })

  describe('updateMultipleProducts', () => {
    it('solo avisa por la fila con pId existente y activo', async () => {
      findById.mockImplementation(async (pId: string) => (pId === 'p-1' ? { pId, pState: 1 } : null))
      const rows = await Mutation.updateMultipleProducts({}, {
        input: [{ pName: 'A', ProPrice: 1 }, { pName: 'B', ProPrice: 1, pId: 'p-1' }, { pName: 'C', ProPrice: 1, pId: 'p-2' }]
      }, context)

      expect(rows).toHaveLength(3)
      expect(create).toHaveBeenCalledTimes(3)
      expect(publish).toHaveBeenCalledTimes(1)
      expect(publish).toHaveBeenCalledWith(...removal('p-1'))
    })

    it('no avisa si la fila activa falla', async () => {
      findById.mockResolvedValue({ pId: 'p-1', pState: 1 })
      create.mockResolvedValue({ success: false, message: 'x', data: null })
      await Mutation.updateMultipleProducts({}, { input: [{ pName: 'B', ProPrice: 1, pId: 'p-1' }] }, context)
      expect(publish).not.toHaveBeenCalled()
    })
  })

  describe('updateStatusProduct', () => {
    it('pState 0 emite; pState 1 o fallo no', async () => {
      await Mutation.updateStatusProduct({}, { pId: 'p-1', pState: 0 }, context)
      expect(publish).toHaveBeenCalledTimes(1)
      expect(publish).toHaveBeenCalledWith(...removal('p-1'))

      publish.mockClear()
      await Mutation.updateStatusProduct({}, { pId: 'p-1', pState: 1 }, context)
      updateStatus.mockResolvedValue({ success: false, message: 'x', data: null })
      await Mutation.updateStatusProduct({}, { pId: 'p-1', pState: 0 }, context)
      expect(publish).not.toHaveBeenCalled()
    })
  })
})
