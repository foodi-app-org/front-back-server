import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { getEmailSender } from '../../../../shared/infrastructure/mail/email-sender.factory'
import { invitationBaseUrl } from '../../../employees/domain/invitation-token'
import { CreateUserUseCase } from '../../../user/index'
import { SequelizeUserRepository } from '../../../user/infrastructure/repositories/sequelize-user.controller.repository'
import { LoginUserUseCase } from '../../auth.module'
import { GoogleLoginUseCase } from '../../application/use-cases/google-login.use-case'
import { RequestPasswordResetUseCase, ResetPasswordUseCase } from '../../application/use-cases/password-reset.use-case'
import { CreateTemporarySessionUseCase, RevokeTemporarySessionUseCase } from '../../application/use-cases/temporary-session.use-case'
import { RefreshTokenUseCase } from '../../application/use-cases/refresh-token.use-case'
import { RevokeTokenUseCase } from '../../application/use-cases/revoke-token.use-case'
import { passwordResetTemplates } from '../delivery/password-reset.templates'
import { SequelizeAccountRepository, SequelizeIdentityRepository } from '../repositories/sequelize-account.repository'
import { SequelizePasswordResetRepository } from '../repositories/sequelize-password-reset.repository'
import { SequelizeRefreshTokenRepository } from '../repositories/sequelize-refresh-token.repository'
import { SequelizeTemporarySessionRepository } from '../repositories/sequelize-temporary-session.repository'
import { SequelizeUserSecurityRepository } from '../repositories/sequelize-user-security.repository'
import { AccountLinkService } from '../../application/use-cases/account-link.use-case'
import { listUserStores } from '../../../../shared/infrastructure/authorization/access-resolver'
import { forgetAuthVersion } from './auth-version.service'
import { BcryptEncrypterService } from './encrypter.service'
import { GoogleJwksVerifier } from './google-jwks-verifier.service'
import { JwtTokenService } from './jwt-token.service'
import { securityAudit } from './security-audit.service'
import { forgetTemporarySession } from './temporary-session.guard'

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)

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

const temporarySessionRepository = new SequelizeTemporarySessionRepository()
const createTemporarySessionUseCase = new CreateTemporarySessionUseCase(temporarySessionRepository, tokenService, securityAudit)
const revokeTemporarySessionUseCase = new RevokeTemporarySessionUseCase(temporarySessionRepository, securityAudit, forgetTemporarySession)

const accountLinkService = new AccountLinkService({
  accounts: accountRepository,
  identities: identityRepository,
  security: userSecurityRepository,
  verifier: googleVerifier,
  verifyPassword: async (email, password) => (await loginUserUseCase.execute(email, password)).user,
  listStores: listUserStores,
  audit: securityAudit,
  notify: async (account, linkedEmail) => {
    await mailer.send({
      to: account.email,
      subject: 'Se vinculó otra cuenta a tu cuenta de Venty',
      html: `<p>Hola ${escapeHtml(account.name || '')},</p>
<p>Tu cuenta se vinculó con <strong>${escapeHtml(linkedEmail)}</strong>. Desde esa cuenta ahora se puede cambiar a tus comercios sin volver a iniciar sesión.</p>
<p>Si no fuiste tú, cambia tu contraseña: eso anula el vínculo de inmediato.</p>`
    })
  }
})

export const AuthServices = {
  createUser: createUserUseCase,
  loginUser: loginUserUseCase,
  refreshToken: refreshTokenUseCase,
  revokeToken: revokeTokenUseCase,
  googleLogin: googleLoginUseCase,
  requestPasswordReset: requestPasswordResetUseCase,
  resetPassword: resetPasswordUseCase,
  createTemporarySession: createTemporarySessionUseCase,
  revokeTemporarySession: revokeTemporarySessionUseCase,
  accountLinks: accountLinkService
}

/**
 * Low-level collaborators exposed so interface-layer handlers (controllers)
 * can issue/persist a brand-new refresh family at login using the shared
 * hashing/family conventions.
 */
export const AuthCollaborators = {
  tokenService,
  refreshTokenRepository,
  userSecurityRepository,
  accountRepository,
  encrypter,
  temporarySessionRepository,
  passwordResetRepository,
  mailer,
  audit: securityAudit
}
