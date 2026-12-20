/** @jest-environment node */
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'

import { BillingHttpError, CLOCK_SKEW_MESSAGE, createBillingClient } from './billing-client'

/** 401 + server Date far from this clock: the device token failed for the clock, not the key. */
describe('billing client · clock skew', () => {
  let server: Server
  let offsetMs = 0
  const identity = { installationId: 'inst-1', publicKeyPem: 'pem', signJws: () => 'device.token.sig' }

  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.setHeader('Date', new Date(Date.now() + offsetMs).toUTCString())
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'bad token' } }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  })
  afterAll(async () => await new Promise<void>(resolve => server.close(() => resolve())))

  const client = () => createBillingClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/billing`)

  it('more than 30 s of skew → clear message to fix the clock', async () => {
    offsetMs = 10 * 60_000
    await expect(client().entitlement(identity)).rejects.toMatchObject({ code: 'CONFLICT', message: CLOCK_SKEW_MESSAGE })
  })

  it('a synced clock keeps the generic rejection', async () => {
    offsetMs = 0
    await expect(client().entitlement(identity)).rejects.toBeInstanceOf(BillingHttpError)
  })
})
