import { createHash } from 'node:crypto'
import type {
 NextFunction, Request, Response
} from 'express'

/**
 * Where attempts are counted. Sliding window: an attempt is allowed when
 * fewer than `limit` attempts happened in the last `windowMs`.
 */
export interface RateLimitStore {
  /**
   * Records an attempt when allowed. Returns the timestamps (ms) of the
   * attempts inside the window BEFORE this one, oldest first.
   */
  hit (key: string, limit: number, windowMs: number, now: number): Promise<number[]>
  /** Timestamps inside the window, oldest first, without recording anything. */
  recent (key: string, windowMs: number, now: number): Promise<number[]>
  /** Forgets every attempt of these keys. */
  clear (keys: string[]): Promise<void>
}

/** Per-process store (tests, and fallback when the database is unavailable). */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly hits = new Map<string, number[]>()

  async hit (key: string, limit: number, windowMs: number, now: number): Promise<number[]> {
    const recent = (this.hits.get(key) ?? []).filter(at => now - at < windowMs)

    if (recent.length < limit) {
      this.hits.set(key, [...recent, now])
      if (this.hits.size > 50_000) this.prune(windowMs, now)
    } else {
      this.hits.set(key, recent)
    }

    return recent
  }

  reset (): void {
    this.hits.clear()
  }

  async recent (key: string, windowMs: number, now: number): Promise<number[]> {
    return (this.hits.get(key) ?? []).filter(at => now - at < windowMs)
  }

  async clear (keys: string[]): Promise<void> {
    for (const key of keys) this.hits.delete(key)
  }

  private prune (windowMs: number, now: number): void {
    for (const [key, list] of this.hits) {
      if (list.every(at => now - at >= windowMs)) this.hits.delete(key)
    }
  }
}

/** Attempts older than this are deleted (longer than any window in use). */
const RETENTION_MS = 24 * 60 * 60 * 1000
/** Purge old rows about once every this many recorded attempts. */
const PURGE_EVERY = 500
/** A database that does not answer in this time counts as unavailable: the limiter goes on with its in-memory store. */
const HIT_TIMEOUT_MS = 5_000

class StoreTimeout extends Error {}

/** The time counts from the start of the work, not the wait in the queue: a slow database must not send a burst to memory. */
const inTime = async <T>(work: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { reject(new StoreTimeout()) }, HIT_TIMEOUT_MS) })

  return await Promise.race([work, deadline]).finally(() => { clearTimeout(timer) })
}

/**
 * Database store: limits survive restarts and are shared by every server
 * instance. Keys are hashed (SHA-256) so e-mails/IPs are never stored.
 * The model is loaded lazily: importing the limiter never opens the DB.
 */
export class DatabaseRateLimitStore implements RateLimitStore {
  private recorded = 0

  /** Last attempt in progress per key; false when the database did not answer it in time. */
  private readonly queue = new Map<string, Promise<boolean>>()

  /** Attempts on one key run one after another: reading and recording is two steps, and a burst would slip between them. */
  async hit (key: string, limit: number, windowMs: number, now: number): Promise<number[]> {
    const turn = (this.queue.get(key) ?? Promise.resolve(true)).then(async answered => {
      // The attempt ahead got no answer: this one does not wait for its own deadline too.
      if (!answered) throw new StoreTimeout()

      return await inTime(this.reserve(key, limit, windowMs, now))
    })
    const settled = turn.then(() => true, error => !(error instanceof StoreTimeout))

    this.queue.set(key, settled)
    void settled.then(() => { if (this.queue.get(key) === settled) this.queue.delete(key) })

    return await turn
  }

  private async reserve (key: string, limit: number, windowMs: number, now: number): Promise<number[]> {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { SequelizeRateLimitHitModel } = require('../../../modules/auth/infrastructure/db/sequelize/models/sequelize-rate-limit-hit.model')
    const { Op } = require('sequelize')
    /* eslint-enable @typescript-eslint/no-require-imports */
    const table = SequelizeRateLimitHitModel.schema('public')
    const hashed = createHash('sha256').update(key).digest('hex')
    const read = async (except: number | null): Promise<number[]> => {
      const rows = await table.findAll({
        attributes: ['at'],
        where: { key: hashed, at: { [Op.gt]: new Date(now - windowMs) }, ...(except === null ? {} : { id: { [Op.ne]: except } }) },
        order: [['at', 'ASC']],
        limit,
        raw: true
      }) as Array<{ at: Date | string }>

      return rows.map(row => new Date(row.at).getTime())
    }
    let recent = await read(null)

    if (recent.length < limit) {
      const mine = await table.create({ key: hashed, at: new Date(now) })

      // Another server may have recorded between the read and the insert: with the row already visible, count the others
      // again and give the slot back if they filled it. Two servers can both be refused, but while the database answers
      // the limit is not exceeded. If only these last steps fail, the first count decides: nothing is counted twice.
      recent = await read(mine.id).catch(() => recent)
      if (recent.length >= limit) {
        await table.destroy({ where: { id: mine.id } }).catch(() => undefined)

        return recent
      }
      if (++this.recorded % PURGE_EVERY === 0) {
        await table.destroy({ where: { at: { [Op.lt]: new Date(now - RETENTION_MS) } } }).catch(() => undefined)
      }
    }

    return recent
  }

  async recent (key: string, windowMs: number, now: number): Promise<number[]> {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { SequelizeRateLimitHitModel } = require('../../../modules/auth/infrastructure/db/sequelize/models/sequelize-rate-limit-hit.model')
    const { Op } = require('sequelize')
    /* eslint-enable @typescript-eslint/no-require-imports */
    const rows = await SequelizeRateLimitHitModel.schema('public').findAll({
      attributes: ['at'],
      where: { key: createHash('sha256').update(key).digest('hex'), at: { [Op.gt]: new Date(now - windowMs) } },
      order: [['at', 'ASC']],
      raw: true
    }) as Array<{ at: Date | string }>

    return rows.map(row => new Date(row.at).getTime())
  }

  async clear (keys: string[]): Promise<void> {
    if (keys.length === 0) return
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { SequelizeRateLimitHitModel } = require('../../../modules/auth/infrastructure/db/sequelize/models/sequelize-rate-limit-hit.model')

    /* eslint-enable @typescript-eslint/no-require-imports */
    await SequelizeRateLimitHitModel.schema('public').destroy({
      where: { key: keys.map(key => createHash('sha256').update(key).digest('hex')) }
    })
  }
}

/**
 * Sliding-window rate limiter.
 *
 * Uses `store` (the database in production) and falls back to an in-memory
 * store if it fails, so a database hiccup never locks everybody out of
 * login: it degrades to the previous per-process behavior.
 */
export class RateLimiter {
  private readonly fallback = new MemoryRateLimitStore()

  constructor (
    private readonly now: () => number = () => Date.now(),
    private readonly store: RateLimitStore = new MemoryRateLimitStore()
  ) {}

  /** Records a hit; `allowed: false` when `limit` was already reached in the window. */
  async consume (key: string, limit: number, windowMs: number): Promise<{ allowed: boolean, retryAfterSeconds: number, remaining: number }> {
    const now = this.now()
    let recent: number[]

    try {
      recent = await this.store.hit(key, limit, windowMs, now)
    } catch {
      recent = await this.fallback.hit(key, limit, windowMs, now)
    }

    if (recent.length >= limit) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)), remaining: 0 }
    }

    // `recent` excludes the hit just recorded.
    return { allowed: true, retryAfterSeconds: 0, remaining: Math.max(0, limit - recent.length - 1) }
  }

  /** Whether `key` is at its limit now, and for how long (records nothing). */
  async peek (key: string, limit: number, windowMs: number): Promise<{ blocked: boolean, retryAfterSeconds: number }> {
    const now = this.now()
    const recent = await this.store.recent(key, windowMs, now).catch(async () => await this.fallback.recent(key, windowMs, now))

    if (recent.length < limit) return { blocked: false, retryAfterSeconds: 0 }
    // A slot frees when the (length - limit + 1)-th oldest attempt leaves the window.
    const freeing = recent[recent.length - limit]

    return { blocked: true, retryAfterSeconds: Math.max(1, Math.ceil((freeing + windowMs - now) / 1000)) }
  }

  /** Forgets the attempts of these keys in both stores. */
  async clear (keys: string[]): Promise<void> {
    await this.fallback.clear(keys)
    await this.store.clear(keys)
  }

  /** Clears the in-memory stores (tests). */
  reset (): void {
    if (this.store instanceof MemoryRateLimitStore) this.store.reset()
    this.fallback.reset()
  }
}

/**
 * Which store the shared limiter uses:
 *  - RATE_LIMIT_STORE=database (default when running the app): persistent and
 *    shared between instances;
 *  - RATE_LIMIT_STORE=memory: the old per-process behavior.
 * Under Jest it defaults to memory so no test writes to a developer database
 * (the database store is tested explicitly against an isolated SQLite).
 */
export const rateLimitStoreMode = (env: NodeJS.ProcessEnv = process.env): 'database' | 'memory' => {
  const value = String(env.RATE_LIMIT_STORE ?? '').trim().toLowerCase()

  if (value === 'memory' || value === 'database') return value

  return env.JEST_WORKER_ID ? 'memory' : 'database'
}

/** Shared limiter for authentication-related endpoints. */
export const authRateLimiter = new RateLimiter(
  () => Date.now(),
  rateLimitStoreMode() === 'memory' ? new MemoryRateLimitStore() : new DatabaseRateLimitStore()
)

export interface RateRule {
  /** Logical bucket name (e.g. "forgot:ip"). */
  name: string
  limit: number
  windowMs: number
  /** Key extractor; return null to skip this rule for the request. */
  key: (req: Request) => string | null
}

export const clientIp = (req: Request): string =>
  String(req.ip || req.socket?.remoteAddress || 'unknown')

export const bodyEmail = (req: Request): string | null => {
  const email = (req.body as { email?: unknown } | undefined)?.email

  return typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : null
}

/**
 * Device identifier supplied by the POS for throttling only. Hash it before
 * using it as a limiter key so the raw browser/device fingerprint is not kept
 * in the limiter store or its database records.
 */
export const bodyDeviceId = (req: Request): string | null => {
  const deviceId = (req.body as { deviceId?: unknown } | undefined)?.deviceId

  if (typeof deviceId !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(deviceId)) return null

  return createHash('sha256').update(deviceId).digest('hex')
}

/** Express middleware: 429 with Retry-After when any rule is exceeded. */
export const rateLimit = (rules: RateRule[], limiter: RateLimiter = authRateLimiter) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    for (const rule of rules) {
      const key = rule.key(req)

      if (!key) continue
      const result = await limiter.consume(`${rule.name}:${key}`, rule.limit, rule.windowMs)

      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds))
        res.status(429).json({
          success: false,
          error: 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.',
          // Which bucket ("login:email", "login:ip"…) and for how long: the client explains it.
          limit: rule.name,
          retryAfterSeconds: result.retryAfterSeconds
        })

        return
      }
      // Attempts left per bucket after this one, for handlers that report it.
      if (res.locals) res.locals.rateRemaining = { ...(res.locals.rateRemaining ?? {}), [rule.name]: result.remaining }
    }
    next()
  }

/**
 * Like `rateLimit`, but an attempt is recorded only when the server actually
 * served it (status < 500). Requests that fail because of the server (broker
 * down, timeouts, 5xx) never eat the person's allowance; only a person who
 * keeps retrying against a working server gets blocked.
 */
export const rateLimitServedOnly = (rules: RateRule[], limiter: RateLimiter = authRateLimiter) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const keyed: Array<{ rule: RateRule, key: string }> = []

    for (const rule of rules) {
      const key = rule.key(req)

      if (key) keyed.push({ rule, key: `${rule.name}:${key}` })
    }
    for (const { rule, key } of keyed) {
      const state = await limiter.peek(key, rule.limit, rule.windowMs)

      if (state.blocked) {
        res.setHeader('Retry-After', String(state.retryAfterSeconds))
        res.status(429).json({
          success: false,
          error: 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.',
          limit: rule.name,
          retryAfterSeconds: state.retryAfterSeconds
        })

        return
      }
    }
    res.once('finish', () => {
      if (res.statusCode >= 500) return
      for (const { rule, key } of keyed) {
        void limiter.consume(key, rule.limit, rule.windowMs).catch(() => undefined)
      }
    })
    next()
  }
