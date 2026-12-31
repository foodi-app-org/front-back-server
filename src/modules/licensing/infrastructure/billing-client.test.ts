/** @jest-environment node */
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'

import {
 BillingHttpError, CLOCK_SKEW_MESSAGE, createBillingClient
} from './billing-client'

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

/** One of the billing host addresses drops connections now and then: the call must not fail for it. */
describe('billing client · unreachable address', () => {
  const DEAD = { address: '192.0.2.1', family: 4 }
  const ALIVE = { address: '127.0.0.1', family: 4 }
  let server: Server
  let received = 0
  let answer = true

  beforeAll(async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    server = createServer((_req, res) => {
      received++
      if (answer) { res.writeHead(201, { 'content-type': 'application/json' }); res.end('{"attemptId":"a"}') }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  })
  beforeEach(() => { received = 0; answer = true })
  afterAll(async () => {
    jest.restoreAllMocks()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })

  const client = (addresses: Array<typeof DEAD>) => createBillingClient(`http://localhost:${(server.address() as AddressInfo).port}/api/v1/billing`, {
    resolve: async () => addresses, connectTimeoutMs: 150, attempts: 3, interactiveTimeoutMs: 300
  })
  const pay = (addresses: Array<typeof DEAD>) => client(addresses).owner('token', 'POST', '/owner/stores/s/checkout', {}, 'idem-key-1')

  it('uses the next address and sends the payment once', async () => {
    await expect(pay([DEAD, ALIVE])).resolves.toEqual({ attemptId: 'a' })
    expect(received).toBe(1)
  })

  it('gives up with a clear message when no address answers', async () => {
    await expect(pay([DEAD])).rejects.toMatchObject({ code: 'BILLING_UNAVAILABLE' })
    expect(received).toBe(0)
  })

  it('never repeats a request that already reached billing', async () => {
    answer = false
    await expect(pay([ALIVE, ALIVE])).rejects.toMatchObject({ code: 'BILLING_UNAVAILABLE' })
    expect(received).toBe(1)
  })
})
