/** @jest-environment node */
const calls: string[] = []
const mockQueue = {
  registerTenant: jest.fn((id: string) => { calls.push(`register:${id}`) }),
  recoverAll: jest.fn(async () => { calls.push('recover')

    return 0 }),
  start: jest.fn(() => { calls.push('start') })
}

jest.mock('../application/report-queue.service', () => ({ ReportQueueService: { getInstance: () => mockQueue } }))
jest.mock('@shared/infrastructure/db/sequelize/store-ids', () => ({ listStoreIds: jest.fn(async () => ['s1', 's2']) }))

import { PubSub } from 'graphql-subscriptions'

import { bootstrapReportWorker } from '../main/report-worker.bootstrap'

/** El trabajador no sondea hasta recuperar los trabajos interrumpidos (evita el reclamo doble). */
describe('arranque del trabajador de reportes', () => {
  beforeEach(() => { calls.length = 0; jest.clearAllMocks() })
  afterEach(() => jest.restoreAllMocks())

  it('registra tenants y recupera antes de iniciar el sondeo', async () => {
    await bootstrapReportWorker(new PubSub())

    expect(calls).toEqual(['register:s1', 'register:s2', 'recover', 'start'])
  })

  it('si la recuperación falla, igual inicia el sondeo', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    mockQueue.recoverAll.mockRejectedValueOnce(new Error('db'))
    await bootstrapReportWorker(new PubSub())

    expect(calls).toEqual(['register:s1', 'register:s2', 'start'])
  })

  it('si no puede leer las tiendas, igual recupera y luego inicia el sondeo', async () => {
    const { listStoreIds } = jest.requireMock('@shared/infrastructure/db/sequelize/store-ids') as { listStoreIds: jest.Mock }

    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    listStoreIds.mockRejectedValueOnce(new Error('db'))
    await bootstrapReportWorker(new PubSub())

    expect(calls).toEqual(['recover', 'start'])
  })
})
