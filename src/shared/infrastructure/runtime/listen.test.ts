import {
 createServer, request, type Server
} from 'node:http'
import net, { type AddressInfo } from 'node:net'

import { listenWithLoopbackGuard } from './listen'

const opened: net.Server[] = []
const track = <T extends net.Server>(server: T): T => {
  opened.push(server)

  return server
}
const closeAll = async (): Promise<void> => {
  await Promise.all(
    opened.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          if (!server.listening) return resolve()
          ;(server as Server).closeAllConnections?.()
          server.close(() => resolve())
        })
    )
  )
}
const app = (): Server =>
  track(
    createServer((_req, res) => res.end('pos')).on('upgrade', (_req, socket) => {
      socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    })
  )
const get = (host: string, port: number, headers: Record<string, string> = {}): Promise<string> =>
  new Promise((resolve, reject) => {
    const req = request({ host, port, path: '/', headers }, (res) => {
      let body = ''

      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => resolve(body))
    })

    req.on('upgrade', (res, socket) => {
      socket.destroy()
      resolve(`upgrade:${res.statusCode}`)
    })
    req.on('error', reject)
    req.end()
  })
const occupyV6 = (port: number): Promise<net.Server> =>
  new Promise((resolve, reject) => {
    const blocker = track(net.createServer())

    blocker.once('error', reject)
    blocker.listen({ host: '::1', port, ipv6Only: true }, () => resolve(blocker))
  })
const freePort = async (): Promise<number> => {
  const probe = net.createServer()

  await new Promise<void>((resolve) => probe.listen({ host: '127.0.0.1', port: 0 }, resolve))
  const { port } = probe.address() as AddressInfo

  await new Promise<void>((resolve) => probe.close(() => resolve()))

  return port
}

describe('listenWithLoopbackGuard', () => {
  afterEach(closeAll)

  it('holds [::1]:port too and serves HTTP and upgrades from it', async () => {
    const server = app()
    const { port, guard } = await listenWithLoopbackGuard(server, 0, '127.0.0.1')

    expect(guard).not.toBeNull()
    track(guard as net.Server)
    expect((guard?.address() as AddressInfo).port).toBe(port)
    await expect(get('::1', port)).resolves.toBe('pos')
    await expect(get('127.0.0.1', port)).resolves.toBe('pos')
    await expect(get('::1', port, { Connection: 'Upgrade', Upgrade: 'websocket' })).resolves.toBe(
      'upgrade:101'
    )
    await expect(occupyV6(port)).rejects.toMatchObject({ code: 'EADDRINUSE' })
  })

  it('does not add a guard for the dual-stack default bind', async () => {
    const result = await listenWithLoopbackGuard(app(), 0, undefined)

    expect(result.guard).toBeNull()
  })

  it('fails like a busy port when [::1]:port belongs to another program (fixed port)', async () => {
    const port = await freePort()

    await occupyV6(port)
    const server = app()

    await expect(listenWithLoopbackGuard(server, port, '127.0.0.1')).rejects.toMatchObject({
      code: 'EADDRINUSE'
    })
    // Not left serving IPv4 on a port shared with someone else.
    expect(server.listening).toBe(false)
  })

  it('retries with another OS port when the assigned one is taken on ::1 (PORT=0)', async () => {
    const server = app()
    const taken: number[] = []

    // Another program grabs [::1]:<assigned> right after the IPv4 bind, once.
    server.once('listening', () => {
      const { port } = server.address() as AddressInfo

      taken.push(port)
      track(net.createServer()).listen({ host: '::1', port, ipv6Only: true })
    })
    const { port, guard } = await listenWithLoopbackGuard(server, 0, '127.0.0.1')

    track(guard as net.Server)
    expect(taken).toHaveLength(1)
    expect(port).not.toBe(taken[0])
    expect(guard).not.toBeNull()
    await expect(get('::1', port)).resolves.toBe('pos')
  })
})
