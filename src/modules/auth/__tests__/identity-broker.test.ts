/** @jest-environment node */
import { createServer, type Server } from 'node:http'

import { IdentityBrokerService } from '../infrastructure/services/identity-broker.service'

describe('authorization URL returned by the identity broker', () => {
  const previousBrokerUrl = process.env.AUTH_BROKER_URL
  let server: Server
  let origin: string
  let authorizationUrl: (transactionId: string) => string
  const start = async () => await new IdentityBrokerService().start({
    purpose: 'LOGIN',
    returnOrigin: origin
  })

  beforeAll(async () => {
    server = createServer(async (request, response) => {
      const chunks: Buffer[] = []

      for await (const chunk of request) chunks.push(chunk)
      const { transactionId } = JSON.parse(Buffer.concat(chunks).toString())

      response.writeHead(201, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ transactionId, authorizationUrl: authorizationUrl(transactionId) }))
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()

    if (!address || typeof address === 'string') throw new Error('Missing test server address')
    origin = `http://127.0.0.1:${address.port}`
    process.env.AUTH_BROKER_URL = origin
  })

  afterAll(async () => {
    if (previousBrokerUrl === undefined) delete process.env.AUTH_BROKER_URL
    else process.env.AUTH_BROKER_URL = previousBrokerUrl
    await new Promise<void>(resolve => server.close(() => resolve()))
  })

  it('accepts one nonempty state without URLSearchParams.size, as on Node 16', async () => {
    authorizationUrl = id => `${origin}/authorize/${id}?state=sealed`
    const descriptor = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, 'size')

    Reflect.deleteProperty(URLSearchParams.prototype, 'size')
    try {
      const result = await start()

      expect(result.authorizationUrl).toBe(authorizationUrl(result.transactionId))
    } finally {
      if (descriptor) Object.defineProperty(URLSearchParams.prototype, 'size', descriptor)
    }
  })

  it('keeps what the person confirms from start until it is consumed once', async () => {
    authorizationUrl = id => `${origin}/authorize/${id}?state=sealed`
    const broker = new IdentityBrokerService()
    const confirmation = { action: 'APPROVE_CORRECTION' as const, resource: 'c-1:h1' }
    const { transactionId } = await broker.start({ purpose: 'ACCOUNT_CONFIRM', actorUserId: 'user-1', confirmation, returnOrigin: origin })

    expect(broker.getPending(transactionId)).toMatchObject({ purpose: 'ACCOUNT_CONFIRM', actorUserId: 'user-1', confirmation })
    expect(broker.consume(transactionId)).toMatchObject({ purpose: 'ACCOUNT_CONFIRM', actorUserId: 'user-1', confirmation })
    expect(broker.consume(transactionId)).toBeNull()
  })

  it.each([
    ['duplicate state', '?state=sealed&state=other'],
    ['extra parameter', '?state=sealed&extra=1'],
    ['empty state', '?state='],
    ['missing state', '?other=sealed'],
    ['oversized state', `?state=${'a'.repeat(4097)}`],
    ['fragment', '?state=sealed#fragment']
  ])('rejects %s', async (_label, suffix) => {
    authorizationUrl = id => `${origin}/authorize/${id}${suffix}`
    await expect(start()).rejects.toThrow('dirección de autenticación no permitida')
  })

  it('rejects an authorization path for a different transaction', async () => {
    authorizationUrl = () => `${origin}/authorize/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa?state=sealed`
    await expect(start()).rejects.toThrow('dirección de autenticación no permitida')
  })

  it('rejects a different origin', async () => {
    authorizationUrl = id => `https://example.com/authorize/${id}?state=sealed`
    await expect(start()).rejects.toThrow('dirección de autenticación no permitida')
  })
})
