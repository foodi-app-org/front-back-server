import type { SecurityAuditPort } from '../../domain/ports/security-audit.port'
import type {
  TemporarySessionMethod,
  TemporarySessionPurpose,
  TemporarySessionRecord,
  TemporarySessionRepository
} from '../../domain/repositories/temporary-session.repository'

export const TEMPORARY_SESSION_MINUTES = Math.min(
  Math.max(Number(process.env.TEMPORARY_SESSION_MINUTES ?? 15) || 15, 1),
  60
)

export interface TemporaryTokenSigner {
  generate (payload: Record<string, unknown> & { email: string, name: string }, options?: { expiresInSeconds?: number }): string
}

export interface TemporarySessionClaims {
  sub: string
  /** Temporary session id. */
  sid: string
  /** Employee id inside the store. */
  eid: string | null
  /** Tenant (store) the session is bound to. */
  tid: string
  purpose: TemporarySessionPurpose
  amr: TemporarySessionMethod
  av: number
}

/**
 * Issues a store-bound, short-lived access token. No refresh token: when it
 * expires the user signs in again. Effective permissions are NOT embedded;
 * they are resolved per request by the authorization layer.
 */
export class CreateTemporarySessionUseCase {
  constructor (
    private readonly sessions: TemporarySessionRepository,
    private readonly signer: TemporaryTokenSigner,
    private readonly audit: SecurityAuditPort,
    private readonly now: () => Date = () => new Date(),
    private readonly minutes = TEMPORARY_SESSION_MINUTES
  ) {}

  async execute (input: {
    user: { id: string, email: string, name: string }
    authVersion: number
    employeeId: string | null
    idStore: string
    purpose: TemporarySessionPurpose
    method: TemporarySessionMethod
    sourceId: string | null
    actorId?: string | null
    ip?: string | null
  }): Promise<{ session: TemporarySessionRecord, token: string }> {
    const expiresAt = new Date(this.now().getTime() + this.minutes * 60_000)

    const session = await this.sessions.create({
      userId: input.user.id,
      employeeId: input.employeeId,
      idStore: input.idStore,
      purpose: input.purpose,
      method: input.method,
      sourceId: input.sourceId,
      expiresAt
    })

    const claims: TemporarySessionClaims = {
      sub: input.user.id,
      sid: session.id,
      eid: input.employeeId,
      tid: input.idStore,
      purpose: input.purpose,
      amr: input.method,
      av: input.authVersion
    }

    const token = this.signer.generate(
      { ...claims, email: input.user.email, name: input.user.name },
      { expiresInSeconds: Math.max(1, Math.floor((expiresAt.getTime() - this.now().getTime()) / 1000)) }
    )

    await this.audit.record({
      type: 'TEMPORARY_SESSION_CREATED',
      userId: input.user.id,
      actorId: input.actorId ?? input.user.id,
      idStore: input.idStore,
      ip: input.ip ?? null,
      metadata: { sessionId: session.id, method: input.method, purpose: input.purpose, minutes: this.minutes }
    })

    return { session, token }
  }
}

export class RevokeTemporarySessionUseCase {
  constructor (
    private readonly sessions: TemporarySessionRepository,
    private readonly audit: SecurityAuditPort,
    private readonly onRevoked: (sessionId: string) => void = () => undefined
  ) {}

  async execute (
    filter: { id?: string, sourceId?: string, userId?: string, idStore?: string },
    context: { reason: string, actorId?: string | null, userId?: string | null, idStore?: string | null }
  ): Promise<string[]> {
    const ids = await this.sessions.revoke(filter, context.reason)
    for (const id of ids) {
      this.onRevoked(id)
      await this.audit.record({
        type: 'TEMPORARY_SESSION_REVOKED',
        userId: context.userId ?? filter.userId ?? null,
        actorId: context.actorId ?? null,
        idStore: context.idStore ?? filter.idStore ?? null,
        metadata: { sessionId: id, reason: context.reason }
      })
    }
    return ids
  }
}
