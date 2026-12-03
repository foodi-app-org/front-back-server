/** Identity asserted by a Google ID token, already verified. */
export interface GoogleIdentity {
  /** Stable Google account id: the only key used to link identities. */
  subject: string
  email: string
  emailVerified: boolean
  name: string
  picture: string | null
  /** OIDC nonce is checked against the locally pending broker transaction. */
  nonce?: string
}

export type GoogleVerificationErrorCode =
  | 'GOOGLE_NOT_CONFIGURED'
  | 'GOOGLE_TOKEN_INVALID'
  | 'GOOGLE_EMAIL_NOT_VERIFIED'

export class GoogleVerificationError extends Error {
  constructor (public readonly code: GoogleVerificationErrorCode, message: string) {
    super(message)
    this.name = 'GoogleVerificationError'
  }
}

/** Verifies a Google ID token server side (never trust client claims). */
export interface GoogleIdTokenVerifier {
  verify (idToken: string): Promise<GoogleIdentity>
}
