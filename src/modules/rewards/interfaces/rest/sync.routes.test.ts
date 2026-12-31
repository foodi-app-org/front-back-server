/** @jest-environment node */
import type { Request, Response } from 'express'

import { SyncAuthenticationError } from '../../application/sync-inbox'

jest.mock('@shared/infrastructure/db/sequelize/store-ids', () => ({ listStoreIds: jest.fn() }))
jest.mock('@shared/infrastructure/db/sequelize/migrations/tenant-runner', () => ({ isTenantSchemaOutdated: () => false }))
jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: jest.fn() }))

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { syncBatchHandler, syncStatusHandler } = require('./sync.routes') as typeof import('./sync.routes')
const call = async (handler: ReturnType<typeof syncBatchHandler>, body: unknown, authorization = 'Bearer token-token-token-token') => {
  const res = { statusCode: 0, body: undefined as unknown, status (code: number) { this.statusCode = code

 return this }, json (value: unknown) { this.body = value

 return this }, end () { return this } }

  await handler({ body, header: (name: string) => (name === 'authorization' ? authorization : undefined) } as unknown as Request, res as unknown as Response)

  return res
}

describe('POST /api/rewards/sync/v1/batches', () => {
  const body = { merchantId: 'store-a', installationId: 'inst-1', events: [] }
  const accept = jest.fn()
  const status = jest.fn()
  const deps = { available: () => true, storeExists: async (id: string) => id === 'store-a', inbox: () => ({ accept, status }) }

  beforeEach(() => { accept.mockReset(); status.mockReset() })

  it('is hidden when the instance is not the central authority', async () => {
    expect((await call(syncBatchHandler({ ...deps, available: () => false }), body)).statusCode).toBe(404)
  })

  it('rejects missing credentials, unknown stores and oversized batches before touching the inbox', async () => {
    const handler = syncBatchHandler(deps)

    expect((await call(handler, body, '')).statusCode).toBe(401)
    expect((await call(handler, { ...body, merchantId: 'store-x' })).statusCode).toBe(401)
    expect((await call(handler, { ...body, merchantId: 'x\'; DROP' })).statusCode).toBe(401)
    expect((await call(handler, { ...body, events: new Array(51).fill({}) })).statusCode).toBe(400)
    expect(accept).not.toHaveBeenCalled()
  })

  it('acknowledges after the inbox commit and maps failures to retryable or unauthenticated responses', async () => {
    const handler = syncBatchHandler(deps)

    accept.mockResolvedValueOnce([{ eventId: 'e1', status: 'ACCEPTED', reason: null }])
    const ok = await call(handler, { ...body, watermark: { coverageFrom: 'a', capturedThrough: 'b' } })

    expect(ok).toMatchObject({ statusCode: 200, body: { acks: [{ eventId: 'e1', status: 'ACCEPTED' }] } })
    expect(accept).toHaveBeenCalledWith({ installationId: 'inst-1', token: 'token-token-token-token', events: [], watermark: { coverageFrom: 'a', capturedThrough: 'b' } })
    accept.mockRejectedValueOnce(new SyncAuthenticationError())
    expect((await call(handler, body)).statusCode).toBe(401)
    accept.mockRejectedValueOnce(new Error('SQLITE_BUSY'))
    expect((await call(handler, body)).statusCode).toBe(503)
  })

  it('serves the official program and confirmations only to an authenticated installation', async () => {
    const handler = syncStatusHandler(deps)

    expect((await call(handler, { merchantId: 'store-a' })).statusCode).toBe(401)
    expect((await call(syncStatusHandler({ ...deps, available: () => false }), body)).statusCode).toBe(404)
    status.mockResolvedValueOnce({ program: null, confirmed: ['first_sale'] })
    expect(await call(handler, body)).toMatchObject({ statusCode: 200, body: { confirmed: ['first_sale'] } })
    expect(status).toHaveBeenCalledWith('inst-1', 'token-token-token-token')
    status.mockRejectedValueOnce(new SyncAuthenticationError())
    expect((await call(handler, body)).statusCode).toBe(401)
  })
})
