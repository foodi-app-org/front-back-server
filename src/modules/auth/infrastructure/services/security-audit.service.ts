import type { SecurityAuditPort, SecurityEventInput } from '../../domain/ports/security-audit.port'
import { SequelizeSecurityEventModel } from '../db/sequelize/models/sequelize-session-audit.models'

const SENSITIVE_KEY = /(token|secret|password|otp|claim|link|url|hash|code)$/i

export class SequelizeSecurityAudit implements SecurityAuditPort {
  async record (event: SecurityEventInput): Promise<void> {
    try {
      const metadata = Object.fromEntries(
        Object.entries(event.metadata ?? {}).filter(([key]) => !SENSITIVE_KEY.test(key))
      )

      await SequelizeSecurityEventModel.schema('public').create({
        type: event.type,
        userId: event.userId ?? null,
        actorId: event.actorId ?? null,
        idStore: event.idStore ?? null,
        ip: event.ip ?? null,
        metadata
      } as never)
    } catch (error) {
      // Auditing must never break the audited operation.
      console.error('[SecurityAudit] could not record', event.type, error instanceof Error ? error.message : '')
    }
  }
}

export const securityAudit: SecurityAuditPort = new SequelizeSecurityAudit()
