import { createHash, randomBytes } from 'node:crypto'

/**
 * One-time code that lets a signed-in browser hand its session over to the desktop app
 * running against the SAME backend (the code is issued and redeemed here, never leaves it).
 *
 * - 256 bits of randomness; only its SHA-256 is kept in memory, never the code itself.
 * - Single use: redeeming deletes the entry before anything else happens.
 * - Short lived and bound to the user (+ preferred store) and their auth version, so a
 *   password change or "sign out everywhere" invalidates pending codes.
 * - In memory on purpose: it lives seconds, a restart simply voids it.
 */
export const HANDOFF_TTL_SECONDS = 60
export const HANDOFF_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/

const MAX_ACTIVE_PER_USER = 5
const MAX_ENTRIES = 1000

interface HandoffEntry {
  userId: string
  idStore: string | null
  authVersion: number
  expiresAt: number
}

export interface RedeemedHandoff {
  userId: string
  idStore: string | null
  authVersion: number
}

const digest = (code: string): string => createHash('sha256').update(code).digest('hex')

export class DesktopHandoffService {
  private readonly entries = new Map<string, HandoffEntry & { createdAt: number }>()

  constructor (
    private readonly now: () => number = () => Date.now(),
    private readonly randomCode: () => string = () => randomBytes(32).toString('base64url')
  ) {}

  issue (input: { userId: string, idStore: string | null, authVersion: number }): { code: string, expiresInSeconds: number } {
    this.prune()

    const own = [...this.entries.entries()].filter(([, entry]) => entry.userId === input.userId)

    if (own.length >= MAX_ACTIVE_PER_USER) {
      own.sort((a, b) => a[1].createdAt - b[1].createdAt)
      for (const [key] of own.slice(0, own.length - MAX_ACTIVE_PER_USER + 1)) this.entries.delete(key)
    }
    if (this.entries.size >= MAX_ENTRIES) {
      const oldest = [...this.entries.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0]

      if (oldest) this.entries.delete(oldest[0])
    }

    const code = this.randomCode()
    const createdAt = this.now()

    this.entries.set(digest(code), {
      userId: input.userId,
      idStore: input.idStore,
      authVersion: input.authVersion,
      createdAt,
      expiresAt: createdAt + HANDOFF_TTL_SECONDS * 1000
    })

    return { code, expiresInSeconds: HANDOFF_TTL_SECONDS }
  }

  /** Consumes the code. Returns null when unknown, already used or expired. */
  redeem (code: unknown): RedeemedHandoff | null {
    if (typeof code !== 'string' || !HANDOFF_CODE_PATTERN.test(code)) return null
    const key = digest(code)
    const entry = this.entries.get(key)

    // Delete first: a code can never be used twice, even if validation below fails.
    this.entries.delete(key)
    if (!entry || entry.expiresAt <= this.now()) return null

    return { userId: entry.userId, idStore: entry.idStore, authVersion: entry.authVersion }
  }

  private prune (): void {
    const now = this.now()

    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key)
    }
  }
}

export const desktopHandoff = new DesktopHandoffService()
