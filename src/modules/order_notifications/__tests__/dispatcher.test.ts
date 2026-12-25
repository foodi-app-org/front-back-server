import { PubSub } from 'graphql-subscriptions'

const dispatchDue = jest.fn()
const nextDueAtMs = jest.fn()
const purge = jest.fn(async () => undefined)

jest.mock('../application/dispatch-notifications', () => ({ dispatchDue }))
jest.mock('../infrastructure/repositories/sequelize-order-notifications.repository', () => ({ SequelizeOrderNotificationsRepository: jest.fn(() => ({ nextDueAtMs, purge })) }))
jest.mock('../infrastructure/sale-state', () => ({ isFullyRefunded: jest.fn() }))
jest.mock('../infrastructure/whatsapp-channel', () => ({ whatsappChannel: jest.fn() }))
jest.mock('@shared/infrastructure/db/sequelize/store-ids', () => ({ listStoreIds: async () => [] }))
jest.mock('@shared/utils/logger.utils', () => ({ LogWarning: jest.fn() }))

import {
 runOrderNotifications, scheduleOrderNotifications, startOrderNotifications
} from '../infrastructure/dispatcher'

describe('despachador por comercio', () => {
  let stop: () => Promise<void>

  beforeEach(() => {
    jest.useFakeTimers()
    dispatchDue.mockReset(); nextDueAtMs.mockReset().mockResolvedValue(null)
    stop = startOrderNotifications(new PubSub())
  })
  afterEach(async () => { await stop(); jest.useRealTimers() })

  it('una sola pasada por comercio a la vez; comercios distintos no se esperan', async () => {
    const ends: Array<() => void> = []

    dispatchDue.mockImplementation(() => new Promise<void>(resolve => { ends.push(resolve) }))
    const passes = [runOrderNotifications('a'), runOrderNotifications('a'), runOrderNotifications('b')]

    expect(dispatchDue).toHaveBeenCalledTimes(2)
    for (const end of ends) end()
    await Promise.all(passes)
  })

  it('si la pasada falla, reintenta con espera creciente y la reinicia al recuperarse', async () => {
    nextDueAtMs.mockImplementation(async () => Date.now())
    dispatchDue.mockRejectedValue(new Error('base bloqueada'))
    await runOrderNotifications('a')
    await jest.advanceTimersByTimeAsync(4_900)
    expect(dispatchDue).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(200)
    expect(dispatchDue).toHaveBeenCalledTimes(2)
    await jest.advanceTimersByTimeAsync(9_800)
    expect(dispatchDue).toHaveBeenCalledTimes(2)
    dispatchDue.mockResolvedValue(undefined)
    await jest.advanceTimersByTimeAsync(300)
    expect(dispatchDue).toHaveBeenCalledTimes(3)
    await jest.advanceTimersByTimeAsync(1_100)
    expect(dispatchDue).toHaveBeenCalledTimes(4)
  })

  it('al detenerse avisa a la pasada, espera a que termine y no programa otra', async () => {
    let end = (): void => undefined
    let stopped = false

    nextDueAtMs.mockResolvedValue(0)
    dispatchDue.mockImplementation(() => new Promise<void>(resolve => { end = resolve }))
    void runOrderNotifications('a')
    expect(dispatchDue.mock.calls[0][0].stopped()).toBe(false)
    const stopping = stop().then(() => { stopped = true })

    expect(dispatchDue.mock.calls[0][0].stopped()).toBe(true)
    await jest.advanceTimersByTimeAsync(0)
    expect(stopped).toBe(false)
    end()
    await stopping
    scheduleOrderNotifications('a', 0)
    await jest.advanceTimersByTimeAsync(600_000)
    expect(dispatchDue).toHaveBeenCalledTimes(1)
  })
})
