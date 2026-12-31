import net from 'node:net'

/** ::1 does not exist on this machine (IPv6 disabled): IPv4 only. */
const IPV6_UNAVAILABLE = ['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EPROTONOSUPPORT']
/**
 * Clients use `http://localhost:<port>`, which may resolve to ::1. With an
 * IPv4-only bind another program could own [::1]:<port> and receive that
 * traffic (and the HttpOnly refresh cookie), so the port is also held on ::1.
 */
const needsLoopbackGuard = (host: string | undefined): boolean =>
  host === '127.0.0.1' || host === '0.0.0.0'
const listenOnce = (server: net.Server, options: net.ListenOptions): Promise<void> =>
  new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      server.removeListener('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      server.removeListener('error', onError)
      resolve()
    }

    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(options)
  })
const closeServer = (server: net.Server): Promise<void> =>
  new Promise((resolve) => {
    if (!server.listening) return resolve()
    server.close(() => resolve())
  })

export interface BoundServer {
  port: number
  /** Listener on [::1]:port that hands its sockets to `server`; null when not needed/available. */
  guard: net.Server | null
}

export interface ListenOptions {
  /** Attempts when the OS assigns the port (PORT=0) and ::1:<port> is taken. */
  attempts?: number
  warn?: (message: string) => void
}

/**
 * Binds `server` and, for IPv4 loopback/wildcard hosts, the same port on ::1.
 * Sockets accepted on ::1 are emitted as `connection` on `server`, so HTTP and
 * WebSocket upgrades are served by the same app. A busy ::1 port is a busy
 * port: retried with another OS port when PORT=0, otherwise EADDRINUSE.
 * Resolves only once every listener is up.
 */
export const listenWithLoopbackGuard = async (
  server: net.Server,
  port: number,
  host: string | undefined,
  { attempts = 5, warn = console.warn }: ListenOptions = {}
): Promise<BoundServer> => {
  const maxAttempts = port === 0 ? Math.max(1, attempts) : 1

  for (let attempt = 1; ; attempt++) {
    await listenOnce(server, { port, host })
    const bound = (server.address() as net.AddressInfo).port

    if (!needsLoopbackGuard(host)) return { port: bound, guard: null }

    const guard = net.createServer((socket) => server.emit('connection', socket))

    try {
      await listenOnce(guard, { host: '::1', port: bound, ipv6Only: true })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? ''

      if (IPV6_UNAVAILABLE.includes(code)) {
        warn('[runtime] IPv6 loopback unavailable; IPv4 only')

        return { port: bound, guard: null }
      }
      // Never keep serving on a port shared with another program.
      await closeServer(server)
      if (code !== 'EADDRINUSE' || attempt >= maxAttempts) throw error
      continue
    }
    guard.on('error', (error) => warn(`[runtime] ::1 listener error: ${error.message}`))

    return { port: bound, guard }
  }
}
