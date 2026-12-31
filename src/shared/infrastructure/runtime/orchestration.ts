import { readFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'

/**
 * Contract between this backend and the process that launches it (the
 * desktop shell). Everything is opt-in through environment variables so a
 * standalone `npm start` keeps its previous behaviour.
 *
 * - PORT=0                  → the OS assigns a free port (no check-then-bind race).
 * - POS_BIND_HOST         → listen address (the desktop shell passes 127.0.0.1).
 * - POS_ALLOWED_ORIGINS   → extra CORS origins (comma separated), e.g. the dynamic Next.js origin.
 * - POS_PUBLIC_ORIGIN     → origin users open (invitation links).
 * - POS_ORCHESTRATED=1    → print one `POS_READY {json}` line on stdout once listening.
 */

export const READY_PREFIX = 'POS_READY '

export interface ReadyPayload {
  service: 'backend'
  pid: number
  host: string
  port: number
  graphqlPath: string
  printManagerPort: number | null
}

export const isOrchestrated = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.POS_ORCHESTRATED === '1'

/** Undefined keeps Node's default (all interfaces), the historical behaviour. */
export const bindHost = (env: NodeJS.ProcessEnv = process.env): string | undefined => {
  const host = env.POS_BIND_HOST?.trim()

  return host ? host : undefined
}

/** `PORT` may be 0 (OS-assigned). Invalid values fall back to the configured default. */
export const listenPort = (fallback: number, env: NodeJS.ProcessEnv = process.env): number => {
  const raw = env.PORT?.trim()

  if (raw === undefined || raw === '') return fallback
  const port = Number(raw)

  return Number.isInteger(port) && port >= 0 && port <= 65535 ? port : fallback
}

const normalizeOrigin = (value: string): string | null => {
  try {
    const url = new URL(value.trim())

    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null

    return url.origin
  } catch {
    return null
  }
}

export const runtimeAllowedOrigins = (env: NodeJS.ProcessEnv = process.env): string[] =>
  (env.POS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map(normalizeOrigin)
    .filter((origin): origin is string => origin !== null)

export const publicOrigin = (env: NodeJS.ProcessEnv = process.env): string | null => {
  if (isOrchestrated(env) && env.POS_SERVICES_FILE) {
    try {
      const state = JSON.parse(readFileSync(env.POS_SERVICES_FILE, 'utf8'))
      const lan = state.instance === env.POS_INSTANCE_ID ? state.services?.lan : undefined

      if (lan?.status === 'ready' && typeof lan.host === 'string' && isIPv4(lan.host) &&
          Number.isInteger(lan.port) && lan.port > 0 && lan.port < 65536) {
        return `http://${lan.host}:${lan.port}`
      }
    } catch {
      // Keep local links available while the registry is being created.
    }
  }

  return env.POS_PUBLIC_ORIGIN ? normalizeOrigin(env.POS_PUBLIC_ORIGIN) : null
}

export const formatReadyLine = (payload: ReadyPayload): string =>
  `${READY_PREFIX}${JSON.stringify(payload)}\n`

/** Tells the launcher the effective endpoints. Only called after `listen` succeeded. */
export const announceReady = (payload: ReadyPayload, env: NodeJS.ProcessEnv = process.env): void => {
  if (!isOrchestrated(env)) return
  process.stdout.write(formatReadyLine(payload))
}

/** Must match front-admin-storev2/electron/src/services/startBackend.ts */
export const DB_LOCKED_PREFIX = 'POS_DB_LOCKED '

export interface DbLockedPayload {
  pid: number | null
  startedAt: string | null
}

export const formatDbLockedLine = (payload: DbLockedPayload): string =>
  `${DB_LOCKED_PREFIX}${JSON.stringify(payload)}\n`

/** Tells the launcher which live server holds the SQLite file, so it can offer to stop it. */
export const announceDbLocked = (payload: DbLockedPayload, env: NodeJS.ProcessEnv = process.env): Promise<void> => {
  if (!isOrchestrated(env)) return Promise.resolve()

  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 1000)

    process.stderr.write(formatDbLockedLine(payload), () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

export interface RuntimeHealth {
  service: 'backend'
  status: 'ok'
  /** 'failed': a migration did not finish at startup, so part of the app may not work. */
  schema: 'ok' | 'failed'
  /** Opaque id given by the launcher; lets it recognise its own instance. */
  instance: string | null
}

let schemaFailed = false

/** A startup migration failed: the server keeps running and health reports it. */
export const reportSchemaFailure = (): void => { schemaFailed = true }

export const runtimeHealth = (env: NodeJS.ProcessEnv = process.env): RuntimeHealth => ({
  service: 'backend',
  status: 'ok',
  schema: schemaFailed ? 'failed' : 'ok',
  instance: env.POS_INSTANCE_ID ?? null
})

/**
 * The launcher keeps our stdin open; when it dies (even SIGKILL) the pipe
 * closes and we shut down instead of lingering as an orphan.
 */
export const watchParent = (
  onParentGone: () => void,
  env: NodeJS.ProcessEnv = process.env,
  stdin: NodeJS.ReadableStream = process.stdin
): boolean => {
  if (!isOrchestrated(env) || env.POS_WATCH_PARENT === '0') return false
  let fired = false
  const fire = (): void => {
    if (fired) return
    fired = true
    onParentGone()
  }

  stdin.on('end', fire)
  stdin.on('close', fire)
  stdin.on('error', fire)
  stdin.resume()

  return true
}

export interface ShutdownSteps {
  /** Synchronous, must not throw (flags, subscriptions). */
  cleanup: () => void
  /** Drains in-flight work (print jobs) and closes listeners; bounded by `timeoutMs`. */
  stop: () => Promise<unknown>
  exit: () => void
  /**
   * Upper bound for `stop`: past it the process exits anyway. Without it, a drain that never ends
   * (a long SQLite statement still running) left an orphan server holding the database: its open
   * read pinned the WAL, which grew to 97 GB under the sales of another process (2026-12-08).
   */
  timeoutMs?: number
  /** Told when the bound expires, before exiting. */
  onTimeout?: () => void
}

export const SHUTDOWN_TIMEOUT_MS = 10_000

/**
 * Single, idempotent shutdown for signals and the parent watcher. On Windows
 * `process.kill(pid, 'SIGTERM')` terminates without running handlers, so the
 * watcher must call this directly instead of signalling itself.
 */
export const createShutdown = ({ cleanup, stop, exit, timeoutMs = SHUTDOWN_TIMEOUT_MS, onTimeout }: ShutdownSteps): (() => void) => {
  let started = false
  let exited = false
  const leave = (): void => {
    if (exited) return
    exited = true
    exit()
  }

  return () => {
    if (started) return
    started = true
    cleanup()
    const bound = setTimeout(() => { onTimeout?.(); leave() }, timeoutMs)

    if (typeof bound.unref === 'function') bound.unref()
    void stop()
      .catch(() => undefined)
      .finally(() => { clearTimeout(bound); leave() })
  }
}
