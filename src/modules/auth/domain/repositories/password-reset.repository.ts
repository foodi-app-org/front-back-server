export interface PasswordResetRepository {
  /** Invalidates every pending token of the user and stores a new hash. */
  issue (input: { userId: string, tokenHash: string, expiresAt: Date, requestIp: string | null }): Promise<void>
  /** Read-only validity check (does not consume). */
  isUsable (tokenHash: string, now: Date): Promise<boolean>
  /**
   * In ONE transaction: consumes the token (only if unused and unexpired),
   * sets the new password hash, marks password/email as proven, bumps the
   * auth version and revokes every refresh token. Returns the user id, or
   * null when the token was invalid, expired or already used.
   */
  consumeAndReset (input: { tokenHash: string, passwordHash: string, now: Date }): Promise<{ userId: string, authVersion: number, hadPassword: boolean } | null>
}
