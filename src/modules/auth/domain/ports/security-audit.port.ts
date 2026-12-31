export type SecurityEventType =
  | 'EMPLOYEE_QR_GENERATED'
  | 'EMPLOYEE_QR_REDEEMED'
  | 'EMPLOYEE_QR_EXPIRED'
  | 'EMPLOYEE_QR_REVOKED'
  | 'EMPLOYEE_QR_CHALLENGE_SENT'
  | 'EMPLOYEE_QR_REDEEM_FAILED'
  | 'TEMPORARY_SESSION_CREATED'
  | 'TEMPORARY_SESSION_REVOKED'
  | 'SALE_CORRECTION_OWNER_DENIED'
  | 'SALE_CORRECTION_OWNER_LOCKED'
  | 'PASSWORD_CREATED'
  | 'PASSWORD_CHANGED'
  | 'PASSWORD_RESET_REQUESTED'
  | 'PASSWORD_RESET_VERIFIED'
  | 'IDENTITY_CONFIRMED'
  | 'ACCOUNT_LINKED'
  | 'ACCOUNT_UNLINKED'
  | 'ACCOUNT_SWITCHED'
  | 'LICENSE_ENROLLED'
  | 'DESKTOP_HANDOFF_ISSUED'
  | 'DESKTOP_HANDOFF_REDEEMED'
  | 'STORE_OWNERSHIP_TRANSFERRED'
  | 'EMPLOYEE_INVITED'
  | 'EMPLOYEE_INVITATION_RESENT'
  | 'EMPLOYEE_INVITATION_REVOKED'
  | 'EMPLOYEE_INVITATION_ACCEPTED'
  | 'EMPLOYEE_ROLE_CHANGED'
  | 'EMPLOYEE_SUSPENDED'
  | 'EMPLOYEE_REACTIVATED'
  | 'EMPLOYEE_REMOVED'
  | 'EMPLOYEE_ACCESS_UNLOCKED'
  | 'DEVICE_PAIRING_CODE_CREATED'
  | 'DEVICE_PAIRED'
  | 'DEVICE_RENAMED'
  | 'DEVICE_REVOKED'
  | 'DEVICE_PAIRING_REQUIREMENT_CHANGED'
  | 'DEVICE_ACCESS_DENIED'
  | 'MEDIA_SOURCE_CONNECTED'
  | 'MEDIA_SOURCE_DISCONNECTED'

export interface SecurityEventInput {
  type: SecurityEventType
  userId?: string | null
  actorId?: string | null
  idStore?: string | null
  ip?: string | null
  /** Never tokens, links, codes or passwords. */
  metadata?: Record<string, string | number | boolean | null>
}

/** Append-only audit trail. Implementations must never throw. */
export interface SecurityAuditPort {
  record (event: SecurityEventInput): Promise<void>
}

export const noopAudit: SecurityAuditPort = { record: async () => undefined }
