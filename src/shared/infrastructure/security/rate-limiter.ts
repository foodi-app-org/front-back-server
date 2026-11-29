import type { NextFunction, Request, Response } from 'express'

/**
 * In-memory sliding-window rate limiter (per process). Enough for a single
 * instance; a shared store (Redis) is required when scaling horizontally.
 */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>()

  constructor (private readonly now: () => number = () => Date.now()) {}

  /** Records a hit; returns false when `limit` was already reached in the window. */
  consume (key: string, limit: number, windowMs: number): { allowed: boolean, retryAfterSeconds: number } {
    const now = this.now()
    const recent = (this.hits.get(key) ?? []).filter(at => now - at < windowMs)

    if (recent.length >= limit) {
      this.hits.set(key, recent)
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)) }
    }

    recent.push(now)
    this.hits.set(key, recent)
    if (this.hits.size > 50_000) this.prune(windowMs)
    return { allowed: true, retryAfterSeconds: 0 }
  }

  reset (): void {
    this.hits.clear()
  }

  private prune (windowMs: number): void {
    const now = this.now()
    for (const [key, list] of this.hits) {
      if (list.every(at => now - at >= windowMs)) this.hits.delete(key)
    }
  }
}

export const authRateLimiter = new RateLimiter()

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

/** Express middleware: 429 with Retry-After when any rule is exceeded. */
export const rateLimit = (rules: RateRule[], limiter: RateLimiter = authRateLimiter) =>
  (req: Request, res: Response, next: NextFunction): void => {
    for (const rule of rules) {
      const key = rule.key(req)
      if (!key) continue
      const result = limiter.consume(`${rule.name}:${key}`, rule.limit, rule.windowMs)
      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds))
        res.status(429).json({ success: false, error: 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.' })
        return
      }
    }
    next()
  }
