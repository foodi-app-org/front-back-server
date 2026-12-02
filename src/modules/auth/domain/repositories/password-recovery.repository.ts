/** Relation of an account with a store, through a phone registered there. */
export type RecoveryRelation = 'OWNER' | 'ACTIVE' | 'INVITED' | 'SUSPENDED' | 'REVOKED'

export interface RecoveryCandidate {
  idStore: string
  storeName: string
  /** Digits only, with country code (same normalization as invitations). */
  phone: string
  relation: RecoveryRelation
}

export type RecoverySendOutcome = 'SENT' | 'NO_SENDER' | 'RATE_LIMITED' | 'FAILED'

/**
 * Where a person's registered WhatsApp numbers live (owner profile/store,
 * employee rows per tenant) and which store can send the code.
 */
export interface RecoveryDirectoryPort {
  /** Every store relation of the account that has a phone registered. */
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
  /** Atomic: true only for the first caller while unconsumed and unexpired. */
  consume (id: string, now: Date): Promise<boolean>
}
