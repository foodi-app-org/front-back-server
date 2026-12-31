const updateStatus = jest.fn()
const editProduct = jest.fn()

jest.mock('../../../main/factories/products-services.factory', () => ({
  ProductServicesTenantFactory: () => ({ updateStatusProduct: { execute: updateStatus }, edit: { execute: editProduct } })
}))

import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import * as relay from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'
import { InventoryLedger } from '@modules/stock/infrastructure/reservations/inventory-ledger'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'

import {
 notifyProductDisabled, notifyProductRestored,productResolvers
} from './products.resolver'

describe('notifyProductDisabled', () => {
  let publish: jest.SpyInstance
  let findAll: jest.Mock
  /** La rama de extras es fire-and-forget: se espera a que termine su promesa. */
  const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0))

  beforeEach(() => {
    publish = jest.spyOn(relay, 'publishInventoryRemoval').mockImplementation(() => undefined)
    findAll = jest.fn().mockResolvedValue([{ exPid: 'ex-1' }, { exPid: 'ex-2' }])
    jest.spyOn(models.ProductExtra, 'schema').mockReturnValue({ findAll } as never)
  })
  afterEach(() => { jest.restoreAllMocks() })

  it('avisa cuando el producto queda deshabilitado y también de sus extras activos', async () => {
    notifyProductDisabled('store-1', { pId: 'p1', pState: 0 })
    expect(publish).toHaveBeenCalledWith('store-1', [{ unitType: 'PRODUCT', unitId: 'p1' }])
    await flush()
    expect(findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { pId: 'p1', exState: 1 } }))
    expect(publish).toHaveBeenCalledWith('store-1', [{ unitType: 'EXTRA', unitId: 'ex-1' }, { unitType: 'EXTRA', unitId: 'ex-2' }])
  })

  it('sin extras activos no publica unidades EXTRA', async () => {
    findAll.mockResolvedValue([])
    notifyProductDisabled('store-1', { pId: 'p1', pState: 0 })
    await flush()
    const extras = publish.mock.calls.flatMap(call => call[1] as Array<{ unitType: string }>).filter(unit => unit.unitType === 'EXTRA')

    expect(extras).toEqual([])
  })

  it('no avisa si sigue activo, si se acaba de crear o si faltan datos', async () => {
    notifyProductDisabled('store-1', { pId: 'p1', pState: 1 })
    notifyProductDisabled('store-1', { pId: 'p1' })
    notifyProductDisabled('store-1', { pId: '', pState: 0 })
    notifyProductDisabled('', { pId: 'p1', pState: 0 })
    notifyProductDisabled('store-1', null)
    await flush()
    expect(publish).not.toHaveBeenCalled()
    expect(findAll).not.toHaveBeenCalled()
  })
})

describe('notifyProductRestored', () => {
  let enqueue: jest.SpyInstance
  let flush: jest.SpyInstance
  let findAll: jest.Mock

  beforeEach(() => {
    enqueue = jest.spyOn(InventoryLedger.prototype, 'enqueue').mockResolvedValue(undefined)
    flush = jest.spyOn(relay, 'scheduleInventoryFlush').mockImplementation(() => undefined)
    findAll = jest.fn().mockResolvedValue([{ exPid: 'ex-1' }, { exPid: 'ex-2' }])
    jest.spyOn(models.ProductExtra, 'schema').mockReturnValue({ findAll } as never)
    jest.spyOn(SequelizeCashRepository.prototype, 'transaction').mockImplementation(async (fn: (tx: never, transaction: never) => Promise<unknown>) => fn({} as never, {} as never) as never)
  })
  afterEach(() => { jest.restoreAllMocks() })

  it('encola la disponibilidad del producto y sus extras activos y programa la publicación', async () => {
    await notifyProductRestored('store-1', 'p1')
    expect(findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { pId: 'p1', exState: 1 } }))
    expect(enqueue).toHaveBeenCalledWith([
      { unitType: 'PRODUCT', unitId: 'p1' }, { unitType: 'EXTRA', unitId: 'ex-1' }, { unitType: 'EXTRA', unitId: 'ex-2' }
    ])
    expect(flush).toHaveBeenCalledWith('store-1')
  })

  it('un fallo no se propaga ni programa la publicación', async () => {
    enqueue.mockRejectedValue(new Error('boom'))
    await expect(notifyProductRestored('store-1', 'p1')).resolves.toBeUndefined()
    expect(flush).not.toHaveBeenCalled()
  })

  it('sin tienda o sin producto no hace nada', async () => {
    await notifyProductRestored('', 'p1')
    await notifyProductRestored('store-1', ' ')
    expect(enqueue).not.toHaveBeenCalled()
  })
})

describe('updateStatusProduct: restaurar publica disponibilidad', () => {
  const context = { restaurant: 'store-1', User: { id: 'u-1' } } as never
  const call = (pState: number) => (productResolvers.Mutation.updateStatusProduct as unknown as (...a: unknown[]) => Promise<unknown>)({}, { pId: 'p1', pState }, context)
  let enqueue: jest.SpyInstance
  let removal: jest.SpyInstance

  beforeEach(() => {
    enqueue = jest.spyOn(InventoryLedger.prototype, 'enqueue').mockResolvedValue(undefined)
    removal = jest.spyOn(relay, 'publishInventoryRemoval').mockImplementation(() => undefined)
    jest.spyOn(relay, 'scheduleInventoryFlush').mockImplementation(() => undefined)
    jest.spyOn(models.ProductExtra, 'schema').mockReturnValue({ findAll: jest.fn().mockResolvedValue([]) } as never)
    jest.spyOn(SequelizeCashRepository.prototype, 'transaction').mockImplementation(async (fn: (tx: never, transaction: never) => Promise<unknown>) => fn({} as never, {} as never) as never)
    updateStatus.mockReset().mockResolvedValue({ success: true, message: 'ok', data: null })
  })
  afterEach(() => { jest.restoreAllMocks() })

  it('pState 1 encola la disponibilidad; pState 0 solo emite la baja', async () => {
    await call(1)
    expect(enqueue).toHaveBeenCalledWith([{ unitType: 'PRODUCT', unitId: 'p1' }])
    enqueue.mockClear()
    removal.mockClear()
    await call(0)
    expect(enqueue).not.toHaveBeenCalled()
    expect(removal).toHaveBeenCalledWith('store-1', [{ unitType: 'PRODUCT', unitId: 'p1' }])
  })
})

describe('editProductFoods: avisa del cambio de catálogo', () => {
  const context = { restaurant: 'store-1', User: { id: 'u-1' } } as never
  const call = (input: Record<string, unknown>) => (productResolvers.Mutation.editProductFoods as unknown as (...a: unknown[]) => Promise<{ success: boolean }>)({}, { input }, context)
  let updated: jest.SpyInstance

  beforeEach(() => {
    updated = jest.spyOn(relay, 'publishCatalogUpdated').mockImplementation(() => undefined)
    jest.spyOn(relay, 'publishInventoryRemoval').mockImplementation(() => undefined)
    editProduct.mockReset()
  })
  afterEach(() => { jest.restoreAllMocks() })

  it('edición confirmada: publica UPDATED con el producto editado (el POS reprecia sus líneas)', async () => {
    editProduct.mockResolvedValue({ success: true, message: 'ok' })
    const result = await call({ pId: 'p1', ProPrice: 1500.67 })

    expect(result.success).toBe(true)
    expect(updated).toHaveBeenCalledWith('store-1', [{ unitType: 'PRODUCT', unitId: 'p1' }])
  })

  it('edición rechazada o inválida: no publica nada', async () => {
    editProduct.mockResolvedValue({ success: false, message: 'no' })
    await call({ pId: 'p1', ProPrice: 1500 })
    await call({ ProPrice: 1500 })
    expect(updated).not.toHaveBeenCalled()
  })
})
