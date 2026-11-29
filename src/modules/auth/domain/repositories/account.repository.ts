export interface AccountRecord {
  id: string
  name: string
  email: string
  password: string | null
}

/** Global accounts (public users) as seen by authentication. */
export interface AccountRepository {
  findById (id: string): Promise<AccountRecord | null>
  /** Case-insensitive: emails are identities, not display strings. */
  findByEmail (email: string): Promise<AccountRecord | null>
  create (input: { name: string, email: string, passwordHash: string }): Promise<AccountRecord>
  updatePasswordHash (id: string, passwordHash: string): Promise<void>
}

export interface IdentityLink {
  userId: string
  provider: string
  subject: string
}

export interface IdentityRepository {
  findBySubject (provider: string, subject: string): Promise<IdentityLink | null>
  /** Race-safe: returns the existing link if another request created it. */
  link (input: IdentityLink & { email: string | null }): Promise<IdentityLink>
}
