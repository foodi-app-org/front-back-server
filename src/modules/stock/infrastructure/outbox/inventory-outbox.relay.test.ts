/** @jest-environment node */
import { scheduleInventoryFlush, settleInventoryFlushes } from './inventory-outbox.relay'

const calls: string[] = []
let failure: Error | null = null

jest.mock('@shared/utils/logger.utils', () => ({ LogDanger: jest.fn() }))
jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: jest.fn() }))
jest.mock('@shared/infrastructure/event-bus', () => ({ eventBus: { publish: jest.fn() } }))
jest.mock('@modules/cash_management/infrastructure/repositories/sequelize-cash.repository', () => ({
  // A slow flush: the "database" answers after the caller would already have closed it.
  SequelizeCashRepository: class {
    async transaction () {
      if (failure) throw failure
      calls.push('start')
      await new Promise(resolve => setTimeout(resolve, 30))
      calls.push('end')

      return null
    }
  }
}))

/** N20: whoever closes the connection must be able to wait for post-commit flushes. */
describe('settleInventoryFlushes', () => {
  it('waits for every scheduled post-commit flush, including one not started yet', async () => {
    scheduleInventoryFlush('store-1')
    scheduleInventoryFlush('store-2')
    expect(calls).toEqual([])
    await settleInventoryFlushes()
    expect(calls).toEqual(['start', 'start', 'end', 'end'])
  })

  it('N23: an unexpected error of a scheduled flush is logged with the store and never rejects', async () => {
    const { LogDanger } = jest.requireMock('@shared/utils/logger.utils') as { LogDanger: jest.Mock }

    // flushBatch logs and swallows storage errors itself; make its own logging fail to reach the outer catch.
    failure = new Error('storage down')
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => { throw new Error('logger broken') })

    try {
      scheduleInventoryFlush('store-9')
      await expect(settleInventoryFlushes()).resolves.toBeUndefined()
      expect(LogDanger).toHaveBeenCalledWith('[inventory-outbox] scheduled flush failed for store store-9: logger broken')
    } finally {
      failure = null
      consoleError.mockRestore()
    }
  })

  it('resolves immediately when nothing is pending', async () => {
    await expect(settleInventoryFlushes()).resolves.toBeUndefined()
  })
})

describe('publishInventoryRemoval', () => {
  it('publica un evento REMOVED con las unidades eliminadas y disponibilidad en cero', async () => {
    const { publishInventoryRemoval, INVENTORY_AVAILABILITY_EVENT } = await import('./inventory-outbox.relay')
    const { eventBus } = await import('@shared/infrastructure/event-bus')
    const publish = jest.spyOn(eventBus, 'publish').mockImplementation(() => undefined as never)

    try {
      publishInventoryRemoval('store-1', [{ unitType: 'EXTRA', unitId: 'ex-1' }])
      expect(publish).toHaveBeenCalledTimes(1)
      const event = publish.mock.calls[0][0] as { name: string, payload: Record<string, unknown> }

      expect(event.name).toBe(INVENTORY_AVAILABILITY_EVENT)
      expect(event.payload).toMatchObject({
        storeId: 'store-1',
        kind: 'REMOVED',
        units: [{ unitType: 'EXTRA', unitId: 'ex-1', onHand: 0, reserved: 0, available: 0, shortage: 0, managed: false }]
      })

      publish.mockClear()
      publishInventoryRemoval('', [{ unitType: 'EXTRA', unitId: 'ex-1' }])
      publishInventoryRemoval('store-1', [])
      expect(publish).not.toHaveBeenCalled()
    } finally {
      publish.mockRestore()
    }
  })

  it('un fallo al notificar no se propaga (el borrado ya está confirmado)', async () => {
    const { publishInventoryRemoval } = await import('./inventory-outbox.relay')
    const { eventBus } = await import('@shared/infrastructure/event-bus')
    const publish = jest.spyOn(eventBus, 'publish').mockImplementation(() => { throw new Error('bus caído') })

    try {
      expect(() => publishInventoryRemoval('store-1', [{ unitType: 'EXTRA', unitId: 'ex-1' }])).not.toThrow()
    } finally {
      publish.mockRestore()
    }
  })
})

describe('publishCatalogUpdated', () => {
  it('publica un evento UPDATED sin unidades (un cliente antiguo no aplica nada)', async () => {
    const { publishCatalogUpdated, INVENTORY_AVAILABILITY_EVENT } = await import('./inventory-outbox.relay')
    const { eventBus } = await import('@shared/infrastructure/event-bus')
    const publish = jest.spyOn(eventBus, 'publish').mockImplementation(() => undefined as never)

    try {
      publishCatalogUpdated('store-1')
      expect(publish).toHaveBeenCalledTimes(1)
      const event = publish.mock.calls[0][0] as { name: string, payload: Record<string, unknown> }

      expect(event.name).toBe(INVENTORY_AVAILABILITY_EVENT)
      expect(event.payload).toMatchObject({ storeId: 'store-1', kind: 'UPDATED', units: [] })

      publish.mockClear()
      publishCatalogUpdated('')
      expect(publish).not.toHaveBeenCalled()
    } finally {
      publish.mockRestore()
    }
  })

  it('con unidades: las nombra con disponibilidad en cero (el cliente no aplica stock de UPDATED)', async () => {
    const { publishCatalogUpdated } = await import('./inventory-outbox.relay')
    const { eventBus } = await import('@shared/infrastructure/event-bus')
    const publish = jest.spyOn(eventBus, 'publish').mockImplementation(() => undefined as never)

    try {
      publishCatalogUpdated('store-1', [{ unitType: 'PRODUCT', unitId: 'p1' }])
      const event = publish.mock.calls[0][0] as { payload: Record<string, unknown> }

      expect(event.payload).toMatchObject({
        kind: 'UPDATED',
        units: [{ unitType: 'PRODUCT', unitId: 'p1', onHand: 0, reserved: 0, available: 0, shortage: 0, managed: false }]
      })
    } finally {
      publish.mockRestore()
    }
  })

  it('un fallo al notificar no se propaga', async () => {
    const { publishCatalogUpdated } = await import('./inventory-outbox.relay')
    const { eventBus } = await import('@shared/infrastructure/event-bus')
    const publish = jest.spyOn(eventBus, 'publish').mockImplementation(() => { throw new Error('bus caído') })

    try {
      expect(() => publishCatalogUpdated('store-1')).not.toThrow()
    } finally {
      publish.mockRestore()
    }
  })
})
