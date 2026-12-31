import { randomBytes } from 'node:crypto'

import type { Encrypter } from '../../domain/interfaces/encrypter.interface'
import type { GoogleIdentity, GoogleIdTokenVerifier } from '../../domain/interfaces/google-id-token-verifier.interface'
import type {
 AccountRecord, AccountRepository, IdentityRepository
} from '../../domain/repositories/account.repository'
import type { RefreshTokenRepository } from '../../domain/repositories/refresh-token.repository'
import type { UserSecurityRepository } from '../../domain/repositories/user-security.repository'

export const GOOGLE_PROVIDER = 'google'

export interface GoogleLoginResult {
  account: AccountRecord
  authVersion: number
  created: boolean
  linked: boolean
}

/**
 * Authenticates with a Google ID token verified server side.
 *
 * Identity is keyed by Google's stable `sub`, never by client data:
 *  1. Known (google, sub) → that account.
 *  2. Unknown sub, existing account with the same (verified) email → link.
 *     If the account's email was never proven, a local password may have
 *     been set by someone else (pre-hijacking): it is invalidated and every
 *     previous session revoked.
 *  3. Otherwise a new account with an unusable random password.
 */
export class GoogleLoginUseCase {
  constructor (
    private readonly verifier: GoogleIdTokenVerifier,
    private readonly accounts: AccountRepository,
    private readonly identities: IdentityRepository,
    private readonly security: UserSecurityRepository,
    private readonly refreshTokens: RefreshTokenRepository,
    private readonly encrypter: Encrypter,
    private readonly now: () => Date = () => new Date()
  ) {}

  async execute (idToken: string): Promise<GoogleLoginResult> {
    const identity = await this.verifier.verify(idToken)

    return await this.executeVerified(identity)
  }

  /** Uses identity claims already verified by the configured central OIDC broker. */
  async executeVerified (identity: GoogleIdentity): Promise<GoogleLoginResult> {

    const known = await this.identities.findBySubject(GOOGLE_PROVIDER, identity.subject)

    if (known) {
      const account = await this.accounts.findById(known.userId)

      if (!account) throw new Error('La cuenta vinculada no existe.')

      return { account, authVersion: (await this.security.get(account.id)).authVersion, created: false, linked: false }
    }

    const existing = await this.accounts.findByEmail(identity.email)

    if (existing) {
      const state = await this.security.get(existing.id)
      // Link first: the unique (provider, subject) index settles races.
      const link = await this.identities.link({
        userId: existing.id, provider: GOOGLE_PROVIDER, subject: identity.subject, email: identity.email
      })

      if (link.userId !== existing.id) throw new Error('La identidad de Google ya pertenece a otra cuenta.')

      let authVersion = state.authVersion

      if (!state.emailVerifiedAt) {
        // Email never proven: whatever password/sessions exist were not
        // necessarily created by the email owner.
        await this.security.clearPassword(existing.id)
        await this.refreshTokens.revokeAllForUser(existing.id, 'account_link')
        authVersion = await this.security.bumpAuthVersion(existing.id)
      }
      await this.security.markEmailVerified(existing.id, this.now())

      return { account: existing, authVersion, created: false, linked: true }
    }

    // New account: random, unusable password until the owner sets one.
    const account = await this.accounts.create({
      name: identity.name,
      email: identity.email,
      passwordHash: await this.encrypter.hash(randomBytes(32).toString('base64url'))
    })
    const link = await this.identities.link({
      userId: account.id, provider: GOOGLE_PROVIDER, subject: identity.subject, email: identity.email
    })

    if (link.userId !== account.id) {
      // Lost a race against a concurrent first login of the same Google user.
      const winner = await this.accounts.findById(link.userId)

      if (!winner) throw new Error('No fue posible vincular la cuenta de Google.')

      return { account: winner, authVersion: (await this.security.get(winner.id)).authVersion, created: false, linked: false }
    }

    await this.security.markEmailVerified(account.id, this.now())

    return { account, authVersion: 0, created: true, linked: true }
  }
}
