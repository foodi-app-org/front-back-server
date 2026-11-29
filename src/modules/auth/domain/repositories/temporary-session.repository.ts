export type TemporarySessionPurpose = 'EMPLOYEE_ACCESS'
export type TemporarySessionMethod = 'SESSION' | 'PASSWORD' | 'EMAIL_CODE'

export interface TemporarySessionRecord {
  id: string
  userId: string
  employeeId: string | null
  idStore: string
  purpose: TemporarySessionPurpose
  method: TemporarySessionMethod
  sourceId: string | null
  createdAt: Date
  expiresAt: Date
  revokedAt: Date | null
}

export interface TemporarySessionRepository {
  create (input: Omit<TemporarySessionRecord, 'id' | 'createdAt' | 'revokedAt'>): Promise<TemporarySessionRecord>
  findById (id: string): Promise<TemporarySessionRecord | null>
  /** Revokes active sessions matching the filter; returns the revoked ids. */
  revoke (filter: { id?: string, sourceId?: string, userId?: string, idStore?: string }, reason: string): Promise<string[]>
}
