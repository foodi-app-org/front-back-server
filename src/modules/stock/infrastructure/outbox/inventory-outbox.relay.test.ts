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
