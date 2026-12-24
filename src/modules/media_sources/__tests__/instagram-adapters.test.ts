/** @jest-environment node */
import {
 createCipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes
} from 'node:crypto'
import {
 createServer, type RequestListener, type Server
} from 'node:http'
import type { AddressInfo } from 'node:net'
import jwt from 'jsonwebtoken'

import {
 isInternalAddress, OutboundError, outboundRequest
} from '../infrastructure/http/outbound-request'
import { inspectImage } from '../infrastructure/images/inspect-image'
import { InstagramGateway, toMediaItem } from '../infrastructure/instagram/instagram.gateway'
import { InstagramBrokerAuthorizer } from '../infrastructure/instagram/instagram-broker.authorizer'
import { mediaUrlOrNull, mockOrigin } from '../infrastructure/instagram/instagram-endpoints'
import { codeOf, jpegBytes } from './support/fakes'

const CDN = 'https://scontent-bog1-1.cdninstagram.com/v/a.jpg?sig=1'
const json = (body: unknown, status = 200) => ({ status, body: Buffer.from(JSON.stringify(body)) })

describe('InstagramGateway', () => {
  it('distingue fotos, carruseles y videos', () => {
    expect(toMediaItem({ id: '1', media_type: 'IMAGE', media_url: CDN })).toMatchObject({ kind: 'PHOTO', previewUrl: CDN, assets: [{ id: '1', kind: 'PHOTO' }] })
    // Video con audio con derechos: media_url no viene; la miniatura solo identifica la publicación.
    expect(toMediaItem({ id: '2', media_type: 'VIDEO', thumbnail_url: CDN })).toMatchObject({ kind: 'VIDEO', previewUrl: CDN })
    const album = toMediaItem({
      id: '3', media_type: 'CAROUSEL_ALBUM', children: { data: [
        { id: '31', media_type: 'VIDEO' }, { id: '32', media_type: 'IMAGE', media_url: CDN }, { id: '33', media_type: 'AUDIO' }] }
    })

    expect(album).toMatchObject({ kind: 'CAROUSEL', previewUrl: CDN })
    expect(album?.assets.map(asset => [asset.id, asset.kind])).toEqual([['31', 'VIDEO'], ['32', 'PHOTO']])
    expect(toMediaItem({ id: '4', media_type: 'HOLOGRAM', media_url: CDN })).toBeNull()
  })

  it('solo entrega el cursor: la dirección «next» lleva el token', async () => {
    const request = jest.fn(async () => json({ data: [], paging: { cursors: { after: 'CUR' }, next: 'https://graph.instagram.com/x?access_token=SECRETO' } }))
    const page = await new InstagramGateway(request as never).page('SECRETO', '1789', null)

    expect(page).toEqual({ items: [], nextCursor: 'CUR' })
  })

  it('última página: sin cursor aunque la API devuelva «after»', async () => {
    const request = jest.fn(async () => json({ data: [], paging: { cursors: { after: 'CUR' } } }))

    expect((await new InstagramGateway(request as never).page('t', '1', null)).nextCursor).toBeNull()
  })

  it.each([
    ['REVOKED', 400, { code: 190 }, 1], ['RATE_LIMITED', 400, { code: 4 }, 1], ['PERMISSION_MISSING', 400, { code: 10 }, 1],
    ['NOT_FOUND', 400, { code: 100 }, 1], ['PROVIDER_UNAVAILABLE', 500, { code: 2 }, 2], ['PROVIDER_UNAVAILABLE', 400, { code: 999, is_transient: true }, 2]
  ])('%s: reintenta solo lo temporal', async (code, status, error, calls) => {
    const request = jest.fn(async () => json({ error }, status as number))

    expect(await codeOf(new InstagramGateway(request as never, 0).account('t'))).toBe(code)
    expect(request).toHaveBeenCalledTimes(calls as number)
  })

  it('un álbum no se descarga como si fuera una foto', async () => {
    const request = jest.fn(async () => json({ id: '3', media_type: 'CAROUSEL_ALBUM', media_url: CDN }))

    expect(await codeOf(new InstagramGateway(request as never).asset('t', '3'))).toBe('NOT_A_PHOTO')
  })

  it.each([
    'http://scontent.cdninstagram.com/a', 'https://cdninstagram.com.evil.io/a', 'https://evilcdninstagram.com/a', 'https://127.0.0.1/a',
    'https://scontent.cdninstagram.com:8443/a', 'https://user@scontent.cdninstagram.com/a', 'file:///etc/passwd', 'javascript:alert(1)'
  ])('descarta direcciones ajenas a Meta: %s', async url => {
    expect(mediaUrlOrNull(url)).toBeNull()
    expect(await codeOf(new InstagramGateway().download(url))).toBe('NOT_FOUND')
  })

  it('el servidor simulado exige un entorno aislado y no productivo', () => {
    const origin = 'http://127.0.0.1:9'

    expect(mockOrigin({ POS_INSTAGRAM_MOCK_ORIGIN: origin })).toBeNull()
    expect(mockOrigin({ POS_INSTAGRAM_MOCK_ORIGIN: origin, POS_DB_ISOLATION_ROOT: '/tmp', NODE_ENV: 'production' })).toBeNull()
    expect(mockOrigin({ POS_INSTAGRAM_MOCK_ORIGIN: 'http://10.0.0.1:9', POS_DB_ISOLATION_ROOT: '/tmp' })).toBeNull()
    expect(mockOrigin({ POS_INSTAGRAM_MOCK_ORIGIN: origin, POS_DB_ISOLATION_ROOT: '/tmp' })).toBe(origin)
  })
})

describe('outboundRequest', () => {
  let server: Server
  const serve = async (listener: RequestListener): Promise<string> => {
    server = createServer(listener)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))

    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  }
  const reasonOf = async (task: Promise<unknown>) => await task.then(() => 'OK', error => (error as OutboundError).reason)
  const options = { allow: () => true, maxBytes: 100, timeoutMs: 500, allowLoopback: true }

  afterEach(() => { server?.closeAllConnections?.(); server?.close() })

  it('no sigue redirecciones', async () => {
    const url = await serve((_req, res) => { res.writeHead(302, { location: 'http://169.254.169.254/' }).end() })

    expect((await outboundRequest(url, options)).status).toBe(302)
  })

  it('corta respuestas mayores al límite, declaradas o no', async () => {
    const url = await serve((req, res) => {
      if (req.url === '/declared') res.setHeader('content-length', 500)
      res.end(Buffer.alloc(500))
    })

    expect(await reasonOf(outboundRequest(url, options))).toBe('TOO_LARGE')
    expect(await reasonOf(outboundRequest(`${url}declared`, options))).toBe('TOO_LARGE')
  })

  it('detecta descargas interrumpidas, lentas y canceladas', async () => {
    const url = await serve((req, res) => {
      if (req.url === '/cut') { res.writeHead(200, { 'content-length': 50 }); res.write('abc'); setTimeout(() => res.destroy(), 20) }
    })

    expect(await reasonOf(outboundRequest(`${url}cut`, options))).toBe('INTERRUPTED')
    expect(await reasonOf(outboundRequest(`${url}slow`, { ...options, timeoutMs: 50 }))).toBe('TIMEOUT')
    const controller = new AbortController()
    const aborted = reasonOf(outboundRequest(`${url}slow`, { ...options, signal: controller.signal }))

    controller.abort()
    expect(await aborted).toBe('ABORTED')
  })

  it('exige https fuera de las pruebas y rechaza nombres que apuntan a la red local', async () => {
    const strict = { ...options, allowLoopback: false }

    expect(await reasonOf(outboundRequest('http://example.com/', strict))).toBe('BLOCKED')
    expect(await reasonOf(outboundRequest('https://localhost/', strict))).toBe('BLOCKED')
  })

  it.each([['127.0.0.1', true], ['10.1.2.3', true], ['169.254.169.254', true], ['::1', true], ['::ffff:192.168.1.1', true],
    ['::ffff:c0a8:101', true], ['fd00::1', true], ['157.240.6.63', false], ['2a03:2880:f205::1', false]])('%s interna: %s', (address, internal) => {
    expect(isInternalAddress(address)).toBe(internal)
  })
})

describe('inspectImage', () => {
  it('lee el tamaño real de imágenes generadas y rechaza lo demás', async () => {
    const sharp = require('sharp') as typeof import('sharp')
    const base = () => sharp({ create: { width: 321, height: 123, channels: 3, background: '#c84' } })

    for (const [mimeType, bytes] of [
      ['image/jpeg', await base().jpeg().toBuffer()], ['image/jpeg', await base().jpeg({ progressive: true }).toBuffer()],
      ['image/png', await base().png().toBuffer()], ['image/webp', await base().webp().toBuffer()], ['image/webp', await base().webp({ lossless: true }).toBuffer()]
    ] as Array<[string, Buffer]>) {
      expect(inspectImage(bytes)).toEqual({ mimeType, width: 321, height: 123 })
    }
    expect(inspectImage(await base().gif().toBuffer())).toBeNull()
    expect(inspectImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull()
    expect(inspectImage(Buffer.alloc(0))).toBeNull()
    for (let i = 0; i < 300; i++) expect(() => inspectImage(Buffer.concat([Buffer.from([0xFF, 0xD8]), randomBytes(200)]))).not.toThrow()
    expect(inspectImage(jpegBytes(5, 6))).toMatchObject({ width: 5, height: 6 })
  })
})

describe('InstagramBrokerAuthorizer', () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const env = {
    AUTH_BROKER_ENABLED: 'true', AUTH_BROKER_URL: 'https://broker.example.com', POS_INSTALLATION_ID: 'install-1',
    AUTH_BROKER_SIGNING_PUBLIC_KEY: rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  }
  const owner = { userId: 'user-1', storeId: 'store-a' }

  interface Sent { transactionId: string, nonce: string, publicKey: string, installationId: string }

  const setup = async () => {
    let sent = {} as Sent
    const request = jest.fn(async (_url: string, options: { json?: unknown }) => {
      sent = options.json as Sent

      return json({ authorizationUrl: `https://broker.example.com/authorize/${sent.transactionId}?state=abc` }, 201)
    })
    const authorizer = new InstagramBrokerAuthorizer(env, request as never)
    const { transactionId } = await authorizer.start(owner, { returnOrigin: 'http://192.168.1.2:3000' })
    /** Mismo formato que `auth-broker-service/lib/instagram.ts`. */
    const assertion = (claims: Record<string, unknown> = {}, signer = rsa.privateKey) => {
      const ephemeral = generateKeyPairSync('x25519')
      const recipient = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: sent.publicKey }, format: 'jwk' })
      const key = Buffer.from(hkdfSync('sha256', diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipient }), transactionId, 'pos-instagram-token-v1', 32))
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)

      cipher.setAAD(Buffer.from(transactionId))
      const body = Buffer.concat([cipher.update(JSON.stringify({ accessToken: 'LARGO', expiresIn: 5184000 })), cipher.final()])
      const sealed = Buffer.concat([Buffer.from(String(ephemeral.publicKey.export({ format: 'jwk' }).x), 'base64url'), iv, cipher.getAuthTag(), body]).toString('base64url')

      return jwt.sign({ purpose: 'INSTAGRAM', transaction_id: transactionId, nonce: sent.nonce, sealed, ...claims },
        signer, { algorithm: 'RS256', issuer: 'https://broker.example.com', audience: 'install-1', expiresIn: 60 })
    }
    const complete = async (who = owner, value = assertion(), id = transactionId) => await codeOf((async () => authorizer.complete(who, id, value))())

    return { authorizer, transactionId, assertion, complete }
  }

  it('abre el token una sola vez', async () => {
    const { authorizer, transactionId, assertion, complete } = await setup()

    expect(authorizer.complete(owner, transactionId, assertion()).accessToken).toBe('LARGO')
    expect(await complete()).toBe('AUTHORIZATION_FAILED')
  })

  it('otro usuario u otro comercio no la completan ni la gastan', async () => {
    const { complete } = await setup()

    expect(await complete({ userId: 'user-2', storeId: 'store-a' })).toBe('AUTHORIZATION_FAILED')
    expect(await complete({ userId: 'user-1', storeId: 'store-b' })).toBe('AUTHORIZATION_FAILED')
    expect(await complete()).toBe('OK')
  })

  it('rechaza credenciales de Google, de otra operación o firmadas por otro', async () => {
    const { complete, assertion } = await setup()

    expect(await complete(owner, assertion({ purpose: undefined }))).toBe('AUTHORIZATION_FAILED')
    expect(await complete(owner, assertion({ transaction_id: 'otra' }))).toBe('AUTHORIZATION_FAILED')
    expect(await complete(owner, assertion({ nonce: 'otro' }))).toBe('AUTHORIZATION_FAILED')
    expect(await complete(owner, assertion({}, generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey))).toBe('AUTHORIZATION_FAILED')
    expect(await complete()).toBe('OK')
  })

  it.each([[503, 'DISABLED'], [404, 'DISABLED'], [400, 'PROVIDER_UNAVAILABLE']])('broker responde %s → %s', async (status, code) => {
    const authorizer = new InstagramBrokerAuthorizer(env, (async () => json({}, status)) as never)

    expect(await codeOf(authorizer.start(owner, { returnOrigin: 'http://localhost:3000' }))).toBe(code)
  })

  it('no abre direcciones de autorización ajenas al broker', async () => {
    const authorizer = new InstagramBrokerAuthorizer(env, (async () => json({ authorizationUrl: 'https://evil.example/authorize/x?state=1' }, 201)) as never)

    expect(await codeOf(authorizer.start(owner, { returnOrigin: 'http://localhost:3000' }))).toBe('PROVIDER_UNAVAILABLE')
  })
})
