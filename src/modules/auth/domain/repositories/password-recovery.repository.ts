/** Relation of an account with a store, through a phone registered there. */
export type RecoveryRelation = 'ACTIVE' | 'INVITED' | 'SUSPENDED' | 'REVOKED'

export interface RecoveryCandidate {
  idStore: string
  storeName: string
  /** Digits only, with country code (same normalization as invitations). */
  phone: string
  relation: RecoveryRelation
}

/** The only definition of "this number can recover this account": used to send the code and again to accept it. */
export const recoverableWith = (candidates: RecoveryCandidate[], phone: string): RecoveryCandidate[] =>
  candidates.filter(candidate => candidate.phone === phone && candidate.relation === 'ACTIVE')

export type RecoverySendOutcome = 'SENT' | 'NO_SENDER' | 'RATE_LIMITED' | 'FAILED'

/**
 * Where a person's registered WhatsApp numbers live (employee rows
 * per tenant) and which store can send the code.
 */
export interface RecoveryDirectoryPort {
  /** Every employee relation with a phone registered. None when the account owns a store. */
  candidates (input: { userId: string, email: string }): Promise<RecoveryCandidate[]>
  /**
   * Sends `text` from the store's own WhatsApp. `NO_SENDER` when it is not
   * linked/ready; `RATE_LIMITED` when the store's hourly sending quota is used
   * up (nothing was sent); `FAILED` when the send failed.
   */
  send (idStore: string, phone: string, text: string): Promise<RecoverySendOutcome>
}

export interface RecoveryChallengeRecord {
  id: string
  userId: string
  idStore: string
  phone: string
  codeHash: string
  attempts: number
  expiresAt: Date
  consumedAt: Date | null
}

export interface RecoveryChallengeRepository {
  /** Invalidates the user's open challenges, purges old rows and stores a new one. */
  create (input: {
    challengeHash: string
    userId: string
    idStore: string
    phone: string
    codeHash: string
    expiresAt: Date
    requestIp: string | null
  }): Promise<void>
  findByHash (challengeHash: string): Promise<RecoveryChallengeRecord | null>
  /**
   * Atomic: counts one attempt only while unconsumed and below `max`.
   * Returns the attempts after this one, or null when none is left.
   */
  reserveAttempt (id: string, max: number): Promise<number | null>
  /** Closes the challenge (max attempts reached). */
  lock (id: string, now: Date): Promise<void>
  /**
   * In ONE transaction: consumes the challenge (only the first caller, while
   * unexpired), checks that its number can still recover the account and
   * issues the reset token. A store changing the number or the employee's
   * state at that moment goes entirely before or after.
   * False, and no token, when any of them does not hold.
   */
  redeem (input: {
    challenge: Pick<RecoveryChallengeRecord, 'id' | 'userId' | 'idStore' | 'phone'>
    now: Date
    reset: { tokenHash: string, expiresAt: Date, requestIp: string | null, provesEmail: boolean }
  }): Promise<boolean>
}
