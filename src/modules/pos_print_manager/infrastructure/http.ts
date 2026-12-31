import { createHash, timingSafeEqual } from 'node:crypto'
import {
 createServer, get, IncomingMessage, Server,ServerResponse
} from 'node:http'

import { PrintManager } from '../application/manager'
import { testTicket } from '../domain/test-ticket'
import {
 invalid, Logger, PrintError
} from '../domain/types'
import { object, validateRequest } from '../domain/validation'
import { ManagerConfig } from '../main/config'
import type { ConfigStore } from './config-store'

export const SERVICE = 'pos-print-manager'
const digest = (s: string): Buffer => createHash('sha256').update(s).digest()
const same = (a: string, b: string): boolean => timingSafeEqual(digest(a), digest(b))

function json(res: ServerResponse, status: number, value: unknown): void {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  res.end(JSON.stringify(value))
}

/** esc-pos-printer posts JSON as text/plain (fetch default for a string body). */
async function body(req: IncomingMessage, max: number): Promise<unknown> {
  const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()

  if (!['', 'application/json', 'text/plain'].includes(type)) throw new PrintError(415, 'CONTENT_TYPE', 'Expected JSON or text/plain')
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') throw new PrintError(415, 'CONTENT_ENCODING', 'Compressed requests not accepted')
  if (Number(req.headers['content-length'] ?? 0) > max) throw new PrintError(413, 'BODY_TOO_LARGE', 'Request too large')

  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    const timer = setTimeout(() => fail(new PrintError(408, 'BODY_TIMEOUT', 'Request body timeout')), 10000)
    const cleanup = (): void => { clearTimeout(timer); req.removeListener('data', data); req.removeListener('end', end); req.removeListener('aborted', aborted); req.removeListener('error', aborted) }
    const fail = (e: Error): void => { cleanup(); reject(e); req.resume() }
    const data = (b: Buffer): void => { size += b.length; if (size > max) fail(new PrintError(413, 'BODY_TOO_LARGE', 'Request too large')); else chunks.push(b) }
    const end = (): void => {
      cleanup()
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^﻿/, ''))) } catch { reject(new PrintError(400, 'INVALID_JSON', 'Invalid JSON')) }
    }
    const aborted = (): void => fail(new PrintError(400, 'BODY_ABORTED', 'Request aborted'))

    req.on('data', data); req.on('end', end); req.on('aborted', aborted); req.on('error', aborted)
  })
}

function allowedHost(host: string | undefined, port: number): boolean {
  return !!host && ['localhost', '127.0.0.1', '[::1]'].some(h => host.toLowerCase() === `${h}:${port}`)
}
// esc-pos-printer may run in the POS page (Next/Electron on loopback); it cannot send custom headers.
const loopbackOrigin = (origin: string): boolean => /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(origin)
const originAllowed = (origin: string, config: ManagerConfig): boolean => loopbackOrigin(origin) || (config.allowBrowser && config.origins.includes(origin))

export function createHttpHandler(manager: PrintManager, config: ManagerConfig, logger: Logger, getPort: () => number, store?: ConfigStore) {
  let active = 0
  const tokenOk = (req: IncomingMessage, key?: unknown): boolean => {
    if (!config.token) return false
    const auth = req.headers.authorization
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined

    return (typeof key === 'string' && same(key, config.token)) || (!!bearer && same(bearer, config.token))
  }
  /** Admin and physical side effects: token when configured; otherwise only local processes (no Origin). */
  const privileged = (req: IncomingMessage, key?: unknown): boolean => config.token ? tokenOk(req, key) : req.headers.origin === undefined

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (active >= config.maxRequests) { req.resume(); res.setHeader('Connection', 'close')

 return json(res, 429, { ok: false, error: 'BUSY' }) }
    active++
    try {
      if (!allowedHost(req.headers.host, getPort())) throw new PrintError(403, 'HOST_DENIED', 'Invalid host')
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) throw new PrintError(403, 'LOCAL_ONLY', 'Local connections only')
      const origin = req.headers.origin

      if (origin !== undefined) {
        if (!originAllowed(origin, config)) throw new PrintError(403, 'ORIGIN_DENIED', 'Browser origin denied')
        res.setHeader('Access-Control-Allow-Origin', origin)
        res.setHeader('Vary', 'Origin')
        // Chrome Private Network Access preflight for https pages calling localhost.
        if (req.headers['access-control-request-private-network'] === 'true') res.setHeader('Access-Control-Allow-Private-Network', 'true')
      }
      if (req.headers['sec-fetch-site'] && origin === undefined && req.headers['sec-fetch-site'] !== 'none') throw new PrintError(403, 'BROWSER_DENIED', 'Browser requests require an allowed origin')
      if (req.method === 'OPTIONS') {
        if (!origin) throw new PrintError(403, 'ORIGIN_DENIED', 'Origin required')
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key')
        res.writeHead(204)

        return void res.end()
      }
      const path = new URL(req.url ?? '/', 'http://localhost').pathname

      if (req.method === 'GET' && path === '/health') return json(res, 200, { ok: true, service: SERVICE, version: 2, port: getPort(), ...(await manager.health()) })
      if (req.method === 'GET' && path === '/printers') return json(res, 200, await manager.list())
      if (req.method === 'GET' && path === '/printers/details') {
        if (!privileged(req)) throw new PrintError(401, 'UNAUTHORIZED', 'Printer details require a local process or the print token')

        return json(res, 200, await manager.details())
      }
      const jobMatch = /^\/v1\/jobs\/([0-9a-f-]{36})$/.exec(path)

      if (req.method === 'GET' && jobMatch) {
        const job = manager.jobs.get(jobMatch[1])

        if (!job) throw new PrintError(404, 'JOB_NOT_FOUND', 'Job not found')

        return json(res, 200, job)
      }
      if (path === '/v1/config' || path.startsWith('/v1/config/') || path === '/v1/printers/refresh') {
        if (!privileged(req)) throw new PrintError(401, 'UNAUTHORIZED', 'Configuration requires a local process or the print token')
        if (path === '/v1/printers/refresh' && req.method === 'POST') { manager.refresh()

 return json(res, 200, await manager.list()) }
        if (!store) throw new PrintError(503, 'CONFIG_UNAVAILABLE', 'Configuration store not available')
        if (req.method === 'GET' && path === '/v1/config') return json(res, 200, store.get())
        if (req.method === 'PUT' && path === '/v1/config') {
          const next = object(await body(req, 256 * 1024))

          return json(res, 200, await store.update(() => next))
        }
        const deviceMatch = /^\/v1\/config\/devices\/(.+)$/.exec(path)

        if (req.method === 'DELETE' && deviceMatch) {
          let name: string

          try { name = decodeURIComponent(deviceMatch[1]) } catch { return invalid('Invalid device name') }

          return json(res, 200, await store.update(c => { delete c.devices[name]

 return c }))
        }
      }
      if (req.method === 'POST' && (path === '/print' || path === '/print-test')) {
        const raw = object(await body(req, config.maxBody))

        // Token gates browsers on non-loopback origins; local processes (the backend adapter) and loopback pages print without it.
        if (origin !== undefined && !loopbackOrigin(origin) && !tokenOk(req, raw.key)) throw new PrintError(401, 'UNAUTHORIZED', 'Invalid print token')
        const id = req.headers['idempotency-key']

        if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(id))) return invalid('Invalid idempotency key')
        const request = validateRequest(path === '/print-test' ? testTicket(raw.printer) : raw, config.maxCommands)

        if (request.payload.some(c => c.type === 'pulse') && !privileged(req, raw.key)) throw new PrintError(403, 'DRAWER_FORBIDDEN', 'Opening the cash drawer from a browser requires the print token')

        return json(res, 200, await manager.submit(request, id))
      }
      throw new PrintError(404, 'NOT_FOUND', 'Endpoint not found')
    } catch (error) {
      req.resume()
      if (!res.headersSent) res.setHeader('Connection', 'close')
      const e = error instanceof PrintError ? error : new PrintError(500, 'INTERNAL_ERROR', 'Print manager error')

      if (!(error instanceof PrintError)) logger.error('[print-manager] Internal request error')

      return json(res, e.status, { ok: false, error: e.code, message: e.message, ...(e.uncertain ? { uncertain: true } : {}) })
    } finally { active-- }
  }
}

function listen(server: Server, host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (e: Error): void => { server.removeListener('listening', ready); reject(e) }
    const ready = (): void => { server.removeListener('error', onError); resolve() }

    server.once('error', onError); server.once('listening', ready)
    server.listen({ host, port, ipv6Only: host === '::1' })
  })
}

/** Identify who holds the port without touching it (never kill foreign processes). */
export function probeOwner(port: number): Promise<'pos' | 'other'> {
  return new Promise(resolve => {
    const req = get({ host: '127.0.0.1', port, path: '/health', headers: { Host: `localhost:${port}` }, timeout: 1500 }, res => {
      let text = ''

      res.setEncoding('utf8')
      res.on('data', (c: string) => { if (text.length < 4096) text += c })
      res.on('end', () => { try { resolve(JSON.parse(text).service === SERVICE ? 'pos' : 'other') } catch { resolve('other') } })
    })

    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve('other'))
  })
}

export async function startHttp(manager: PrintManager, config: ManagerConfig, logger: Logger, store?: ConfigStore): Promise<{ port: number; close(): Promise<void> }> {
  let port = config.port
  const handler = createHttpHandler(manager, config, logger, () => port, store)
  const servers: Server[] = []
  const make = (): Server => {
    const s = createServer((req, res) => { void handler(req, res) })

    // Sockets above maxConnections are destroyed (network error); keep it well above maxRequests so excess load gets a 429.
    s.requestTimeout = 15000; s.headersTimeout = 10000; s.keepAliveTimeout = 2000; s.maxConnections = 256
    servers.push(s)

    return s
  }

  try {
    const v4 = make()

    try { await listen(v4, '127.0.0.1', port) } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e
      const owner = await probeOwner(port)

      // Never start a second POS instance; a foreign program on the preferred port is avoided with an OS-assigned port.
      if (owner === 'pos') throw new PrintError(409, 'ALREADY_RUNNING', `Another POS print manager already serves port ${port}`)
      if (!config.portFallback) throw new PrintError(409, 'PORT_IN_USE', `Port ${port} is used by another program`)
      logger.warn(`[print-manager] Port ${port} is used by another program; using a random port (legacy clients fixed to ${port} will not reach it)`)
      servers.length = 0
      await listen(make(), '127.0.0.1', 0)
    }
    const v4Bound = servers[0]

    port = (v4Bound.address() as { port: number }).port
    try { await listen(make(), '::1', port) } catch (e) {
      const code = (e as NodeJS.ErrnoException).code

      if (!['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EPROTONOSUPPORT'].includes(code ?? '')) throw e
      logger.warn('[print-manager] IPv6 loopback unavailable; IPv4 only')
    }
  } catch (e) {
    for (const s of servers) { s.close(); s.closeAllConnections?.() }
    throw e
  }
  for (const s of servers) s.on('error', () => logger.error('[print-manager] HTTP listener error'))
  let closing: Promise<void> | undefined

  return {
    port,
    close: () => closing ??= (async () => {
      const drain = manager.stop()
      const closed = Promise.all(servers.map(s => new Promise<void>(resolve => { s.close(() => resolve()); s.closeIdleConnections?.() })))
      let timer: ReturnType<typeof setTimeout> | undefined

      await Promise.race([Promise.all([drain, closed]), new Promise(resolve => { timer = setTimeout(resolve, config.shutdownMs) })])
      if (timer) clearTimeout(timer)
      for (const s of servers) s.closeAllConnections?.()
    })()
  }
}
