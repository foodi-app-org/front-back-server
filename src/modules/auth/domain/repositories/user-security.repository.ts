export interface UserSecurityState {
  authVersion: number
  passwordSetAt: Date | null
  emailVerifiedAt: Date | null
}

/** Credential state of the global identity (public schema). */
export interface UserSecurityRepository {
  get (userId: string): Promise<UserSecurityState>
  /** Atomic increment; returns the new version. Invalidates every token. */
  bumpAuthVersion (userId: string): Promise<number>
  markPasswordSet (userId: string, at: Date): Promise<void>
  markEmailVerified (userId: string, at: Date): Promise<void>
  /** The stored password must no longer be accepted (pre-hijack defense). */
  clearPassword (userId: string): Promise<void>
}

export const DEFAULT_SECURITY_STATE: UserSecurityState = {
  authVersion: 0,
  passwordSetAt: null,
  emailVerifiedAt: null
}
