/** @jest-environment node */
const run = jest.fn()

jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: () => ({ getDialect: () => 'sqlite' }) }))
jest.mock('@shared/infrastructure/db/sequelize/store-ids', () => ({ listStoreIds: async () => [] }))
jest.mock('@shared/infrastructure/db/sequelize/migrations/tenant-runner', () => ({ isTenantSchemaOutdated: () => false }))
jest.mock('./program.factory', () => ({ createRewardsAchievementsRunner: () => ({ run }) }))

import { eventBus } from '@shared/infrastructure/event-bus'

import { CASH_MANAGEMENT_EVENT } from '../../cash_management/domain/events/cash-management-changed.event'
import { startRewardsAchievements } from './achievements-worker'

/**
 * Rewards must never affect sales, refunds, cash, inventory or accounting: it reacts after the
 * financial transaction committed, outside its call stack, and swallows its own failures.
 */
describe('rewards achievements worker isolation', () => {
  beforeEach(() => { jest.useFakeTimers(); run.mockReset() })
  afterEach(() => jest.useRealTimers())

  it('a failing or unavailable Rewards evaluation never reaches the publisher of the sale signal', async () => {
    run.mockRejectedValue(new Error('SQLITE_CORRUPT rewards_entitlements'))
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const stop = startRewardsAchievements({} as NodeJS.ProcessEnv)
    const signal = { name: CASH_MANAGEMENT_EVENT, occurredOn: new Date(), payload: { eventId: 'e1', storeId: 'store-a', topics: ['SALES'], kind: 'CHANGE' } }

    expect(() => eventBus.publish(signal)).not.toThrow()
    expect(run).not.toHaveBeenCalled() // never inside the publisher (the committed sale) call stack
    await jest.advanceTimersByTimeAsync(1_600)
    expect(run).toHaveBeenCalledWith(true)
    expect(warn).toHaveBeenCalledWith('[rewards] achievements evaluation failed', expect.objectContaining({ store: 'store-a' }))
    stop()
    warn.mockRestore()
  })

  it('can be switched off without touching the financial flow', () => {
    const stop = startRewardsAchievements({ REWARDS_ACHIEVEMENTS: '0' } as NodeJS.ProcessEnv)

    eventBus.publish({ name: CASH_MANAGEMENT_EVENT, occurredOn: new Date(), payload: { eventId: 'e2', storeId: 'store-a', topics: ['SALES'], kind: 'CHANGE' } })
    jest.advanceTimersByTime(5_000)
    expect(run).not.toHaveBeenCalled()
    stop()
  })
})
