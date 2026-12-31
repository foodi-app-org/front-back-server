import { BRAND_NAME } from '@shared/constants/brand'

import { listUserStores } from '../../../../shared/infrastructure/authorization/access-resolver'
import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { getEmailSender , resolveSmtpConfig } from '../../../../shared/infrastructure/mail/email-sender.factory'
import { authRateLimiter } from '../../../../shared/infrastructure/security/rate-limiter'
import { invitationBaseUrl } from '../../../employees/domain/invitation-token'
import { CreateUserUseCase } from '../../../user/index'
import { SequelizeUserRepository } from '../../../user/infrastructure/repositories/sequelize-user.controller.repository'
import { getWhatsappGateway } from '../../../whatsapp_sessions/infrastructure/gateway'
import { AccountLinkService } from '../../application/use-cases/account-link.use-case'
import { AccountSecurityService } from '../../application/use-cases/account-security.use-case'
import { GoogleLoginUseCase } from '../../application/use-cases/google-login.use-case'
import { RequestPasswordResetUseCase, ResetPasswordUseCase } from '../../application/use-cases/password-reset.use-case'
import { RefreshTokenUseCase } from '../../application/use-cases/refresh-token.use-case'
import { RevokeTokenUseCase } from '../../application/use-cases/revoke-token.use-case'
import { CreateTemporarySessionUseCase, RevokeTemporarySessionUseCase } from '../../application/use-cases/temporary-session.use-case'
import { WhatsappPasswordRecoveryUseCase } from '../../application/use-cases/whatsapp-password-recovery.use-case'
import { LoginUserUseCase } from '../../auth.module'
import { passwordResetTemplates } from '../delivery/password-reset.templates'
import { SequelizeAccountRepository, SequelizeIdentityRepository } from '../repositories/sequelize-account.repository'
import { SequelizePasswordRecoveryRepository } from '../repositories/sequelize-password-recovery.repository'
import { SequelizePasswordResetRepository } from '../repositories/sequelize-password-reset.repository'
import { SequelizeRefreshTokenRepository } from '../repositories/sequelize-refresh-token.repository'
import { SequelizeTemporarySessionRepository } from '../repositories/sequelize-temporary-session.repository'
import { SequelizeUserSecurityRepository } from '../repositories/sequelize-user-security.repository'
import { clearLoginAttempts, LOGIN_EMAIL_LIMIT } from './access-locks'
import { forgetAuthVersion } from './auth-version.service'
import { BcryptEncrypterService } from './encrypter.service'
import { GoogleJwksVerifier } from './google-jwks-verifier.service'
import { identityProofs } from './identity-proof.service'
import { JwtTokenService } from './jwt-token.service'
import { SequelizeRecoveryDirectory } from './password-recovery-directory'
import { securityAudit } from './security-audit.service'
import { forgetTemporarySession } from './temporary-session.guard'

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c] ?? c)
const userRepository = new SequelizeUserRepository(MigrationFolder.Public)
const encrypter = new BcryptEncrypterService()
const tokenService = new JwtTokenService()
const refreshTokenRepository = new SequelizeRefreshTokenRepository(MigrationFolder.Public)
const userSecurityRepository = new SequelizeUserSecurityRepository()
const accountRepository = new SequelizeAccountRepository()
const identityRepository = new SequelizeIdentityRepository()
const passwordResetRepository = new SequelizePasswordResetRepository()
const mailer = getEmailSender()
const createUserUseCase = new CreateUserUseCase(userRepository, tokenService, encrypter)
const loginUserUseCase = new LoginUserUseCase(userRepository, tokenService, encrypter, userSecurityRepository)
const refreshTokenUseCase = new RefreshTokenUseCase(refreshTokenRepository, tokenService)
const revokeTokenUseCase = new RevokeTokenUseCase(refreshTokenRepository, tokenService)
const googleVerifier = new GoogleJwksVerifier()
const googleLoginUseCase = new GoogleLoginUseCase(
  googleVerifier,
  accountRepository,
  identityRepository,
  userSecurityRepository,
  refreshTokenRepository,
  encrypter
)
const requestPasswordResetUseCase = new RequestPasswordResetUseCase(
  accountRepository,
  passwordResetRepository,
  mailer,
  passwordResetTemplates,
  invitationBaseUrl,
  () => new Date(),
  securityAudit
)
const resetPasswordUseCase = new ResetPasswordUseCase(
  passwordResetRepository,
  accountRepository,
  encrypter,
  mailer,
  passwordResetTemplates,
  forgetAuthVersion,
  () => new Date(),
  securityAudit
)
/** Recovery by WhatsApp code while there is no e-mail provider. */
const whatsappPasswordRecoveryUseCase = new WhatsappPasswordRecoveryUseCase(
  accountRepository,
  new SequelizeRecoveryDirectory(getWhatsappGateway),
  new SequelizePasswordRecoveryRepository(),
  () => new Date(),
  securityAudit,
  async (key, limit, windowMs) => await authRateLimiter.consume(key, limit, windowMs)
)

/** Which recovery channels the client may offer (e-mail only with real SMTP). */
export const passwordRecoveryOptions = (): { email: boolean, whatsapp: boolean } => ({
  email: resolveSmtpConfig() !== null,
  whatsapp: true
})

const temporarySessionRepository = new SequelizeTemporarySessionRepository()
const createTemporarySessionUseCase = new CreateTemporarySessionUseCase(temporarySessionRepository, tokenService, securityAudit)
const revokeTemporarySessionUseCase = new RevokeTemporarySessionUseCase(temporarySessionRepository, securityAudit, forgetTemporarySession)

/** Account-link security e-mails (link created / account entered). Default OFF. */
export const accountLinkEmailsEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.ACCOUNT_LINK_EMAILS === 'true'

const accountLinkService = new AccountLinkService({
  accounts: accountRepository,
  identities: identityRepository,
  security: userSecurityRepository,
  verifier: googleVerifier,
  verifyPassword: async (email, password) => (await loginUserUseCase.execute(email, password)).user,
  listStores: listUserStores,
  audit: securityAudit,
  // Security e-mails are OFF unless ACCOUNT_LINK_EMAILS=true (e-mail delivery
  // is out of scope for now). Without them linking and switching work the same.
  ...(accountLinkEmailsEnabled()
    ? {
      notify: async (account, linkedEmail) => {
        await mailer.send({
          to: account.email,
          subject: `Se vinculó otra cuenta a tu cuenta de ${BRAND_NAME}`,
          html: `<p>Hola ${escapeHtml(account.name || '')},</p>
    <p>Tu cuenta se vinculó con <strong>${escapeHtml(linkedEmail)}</strong>. Desde esa cuenta ahora se puede cambiar a tus comercios sin volver a iniciar sesión.</p>
    <p>Si no fuiste tú, cambia tu contraseña: eso anula el vínculo de inmediato.</p>`
        })
      },
      notifySwitch: async (account, fromEmail, at) => {
        const when = new Intl.DateTimeFormat('es-CO', { dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Bogota' }).format(at)

        await mailer.send({
          to: account.email,
          subject: `Alguien entró a tu cuenta de ${BRAND_NAME} desde una cuenta vinculada`,
          html: `<p>Hola ${escapeHtml(account.name || '')},</p>
    <p>El ${escapeHtml(when)} se entró a tu cuenta desde la cuenta vinculada <strong>${escapeHtml(fromEmail)}</strong>, usando el selector de comercios.</p>
    <p>Si fuiste tú, no tienes que hacer nada. Si no lo reconoces, cambia tu contraseña de inmediato: eso cierra tus sesiones y anula todos tus vínculos.</p>`
        })
      }
      }
    : {})
})
const accountSecurityService = new AccountSecurityService({
  accounts: accountRepository,
  security: userSecurityRepository,
  resets: passwordResetRepository,
  audit: securityAudit,
  consumeProof: (proof, scope) => identityProofs.consume(proof, scope),
  verifyPassword: async (account, password) => {
    try {
      return String((await loginUserUseCase.execute(account.email, password)).user.id ?? '') === account.id
    } catch (error) {
      // Una falla del sistema no es una contraseña errada.
      if (error instanceof Error && error.message.includes('Invalid credentials')) return false
      throw error
    }
  },
  reservePasswordAttempt: async email => {
    const attempt = await authRateLimiter.consume(`${LOGIN_EMAIL_LIMIT.name}:${email.trim().toLowerCase()}`, LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs)

    return attempt.allowed ? null : Math.max(1, Math.ceil(attempt.retryAfterSeconds / 60))
  },
  clearPasswordAttempts: async email => { await clearLoginAttempts(email) }
})

export const AuthServices = {
  createUser: createUserUseCase,
  loginUser: loginUserUseCase,
  refreshToken: refreshTokenUseCase,
  revokeToken: revokeTokenUseCase,
  googleLogin: googleLoginUseCase,
  requestPasswordReset: requestPasswordResetUseCase,
  resetPassword: resetPasswordUseCase,
  whatsappPasswordRecovery: whatsappPasswordRecoveryUseCase,
  createTemporarySession: createTemporarySessionUseCase,
  revokeTemporarySession: revokeTemporarySessionUseCase,
  accountLinks: accountLinkService,
  accountSecurity: accountSecurityService
}

/**
 * Low-level collaborators exposed so interface-layer handlers (controllers)
 * can issue/persist a brand-new refresh family at login using the shared
 * hashing/family conventions.
 */
export const AuthCollaborators = {
  tokenService,
  googleVerifier,
  refreshTokenRepository,
  userSecurityRepository,
  accountRepository,
  encrypter,
  temporarySessionRepository,
  passwordResetRepository,
  mailer,
  audit: securityAudit
}
