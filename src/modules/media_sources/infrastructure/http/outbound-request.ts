import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import {
 type ClientRequest, type IncomingMessage, request as httpRequest
} from 'node:http'
import { request as httpsRequest } from 'node:https'
import {
 BlockList, isIP, type LookupFunction
} from 'node:net'

export class OutboundError extends Error {
  constructor (readonly reason: 'BLOCKED' | 'OFFLINE' | 'TIMEOUT' | 'TOO_LARGE' | 'INTERRUPTED' | 'ABORTED') {
    super(`Outbound request failed: ${reason}`)
    this.name = 'OutboundError'
  }
}

const internal = new BlockList()
const V4: Array<[string, number]> = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]
]
const V6: Array<[string, number]> = [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]

V4.forEach(([net, prefix]) => { internal.addSubnet(net, prefix, 'ipv4') })
V6.forEach(([net, prefix]) => { internal.addSubnet(net, prefix, 'ipv6') })

export const isInternalAddress = (address: string): boolean => {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1]
  const value = mapped ?? address
  const family = isIP(value)

  if (family === 0) return true
  // Any other mapped notation (hexadecimal) is refused outright.
  if (family === 6 && /^::ffff:/i.test(value)) return true

  return internal.check(value, family === 6 ? 'ipv6' : 'ipv4')
}

/** Checked on the address actually dialed: a public name that resolves to the local network is refused. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
    if (error) { callback(error, '', 0)

 return }
    if (addresses.length === 0 || addresses.some(item => isInternalAddress(item.address))) {
      callback(new OutboundError('BLOCKED') as NodeJS.ErrnoException, '', 0)

      return
    }
    if ((options as { all?: boolean }).all) {
      (callback as unknown as (error: null, addresses: LookupAddress[]) => void)(null, addresses)

      return
    }
    callback(null, addresses[0].address, addresses[0].family)
  })
}

export interface OutboundOptions {
  /** Exact decision on the parsed address; anything not accepted never leaves the process. */
  allow: (url: URL) => boolean
  method?: 'GET' | 'POST'
  json?: unknown
  maxBytes: number
  timeoutMs: number
  signal?: AbortSignal
  /** Only for the simulated provider of isolated tests. */
  allowLoopback?: boolean
}

export interface OutboundResponse {
  status: number
  body: Buffer
}

/**
 * HTTPS request to an allowed host with a total deadline and a byte limit. Redirects are not followed.
 * Errors never include the address: it may carry a token.
 */
export const outboundRequest = async (rawUrl: string, options: OutboundOptions): Promise<OutboundResponse> => {
  let url: URL

  try { url = new URL(rawUrl) } catch { throw new OutboundError('BLOCKED') }
  const loopback = options.allowLoopback === true && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')

  if ((url.protocol !== 'https:' && !loopback) || url.username || url.password || !options.allow(url)) {
    throw new OutboundError('BLOCKED')
  }
  if (options.signal?.aborted) throw new OutboundError('ABORTED')
  const payload = options.json === undefined ? null : JSON.stringify(options.json)

  return await new Promise((resolve, reject) => {
    let settled = false
    let request: ClientRequest | null = null
    const onAbort = (): void => { finish(new OutboundError('ABORTED')) }
    const deadline = setTimeout(() => { finish(new OutboundError('TIMEOUT')) }, options.timeoutMs)
    const finish = (error: OutboundError | null, response?: OutboundResponse): void => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      options.signal?.removeEventListener('abort', onAbort)
      if (error) {
        request?.destroy()
        reject(error)
      } else resolve(response as OutboundResponse)
    }

    options.signal?.addEventListener('abort', onAbort)

    const receive = (response: IncomingMessage): void => {
      if (Number(response.headers['content-length'] ?? 0) > options.maxBytes) {
        finish(new OutboundError('TOO_LARGE'))

        return
      }
      const chunks: Buffer[] = []
      let received = 0

      response.on('data', (chunk: Buffer) => {
        received += chunk.length
        if (received > options.maxBytes) finish(new OutboundError('TOO_LARGE'))
        else chunks.push(chunk)
      })
      response.on('end', () => {
        finish(response.complete ? null : new OutboundError('INTERRUPTED'), { status: response.statusCode ?? 0, body: Buffer.concat(chunks) })
      })
      response.on('error', () => { finish(new OutboundError('INTERRUPTED')) })
      response.on('close', () => { finish(new OutboundError('INTERRUPTED')) })
    }

    request = (loopback ? httpRequest : httpsRequest)(url, {
      method: options.method ?? 'GET',
      headers: {
        accept: '*/*',
        ...(payload === null ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) })
      },
      ...(loopback ? {} : { lookup: publicLookup })
    }, receive)
    request.on('error', error => { finish(error instanceof OutboundError ? error : new OutboundError('OFFLINE')) })
    request.end(payload ?? undefined)
  })
}
