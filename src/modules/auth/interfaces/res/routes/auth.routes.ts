import { Router } from 'express'

import {
 bodyEmail, clientIp, rateLimit, rateLimitServedOnly
} from '../../../../../shared/infrastructure/security/rate-limiter'
import { LOGIN_EMAIL_LIMIT } from '../../../infrastructure/services/access-locks'
import { AccountSecurityController } from '../controllers/account-security.controller'
import { AuthController } from '../controllers/auth.controller'
import { createIdentityBrokerStartRules } from './identity-broker-rate-limits'

const router = Router()
const authController = new AuthController()
const accountSecurity = new AccountSecurityController()
const MINUTE = 60_000
/** Brute force / abuse limits per IP and per email (in-memory, per instance). */
/**
 * Google sign-in has its own per-IP bucket: failed passwords never block it
 * (decided: Google is a different factor and must stay available).
 */
const googleLimits = rateLimit([
  { name: 'google:ip', limit: 30, windowMs: 15 * MINUTE, key: clientIp }
])
const isDevelopment = process.env.NODE_ENV === 'development'
const brokerStartLimits = rateLimitServedOnly(createIdentityBrokerStartRules({ development: isDevelopment }))
const brokerPollLimits = rateLimit([{ name: 'identity-broker-poll:ip', limit: 300, windowMs: 15 * MINUTE, key: clientIp }])
const loginLimits = rateLimit([
  { name: 'login:ip', limit: 20, windowMs: 15 * MINUTE, key: clientIp },
  { ...LOGIN_EMAIL_LIMIT, key: bodyEmail }
])
const forgotLimits = rateLimit([
  { name: 'forgot:ip', limit: 10, windowMs: 60 * MINUTE, key: clientIp },
  { name: 'forgot:email', limit: 5, windowMs: 60 * MINUTE, key: bodyEmail }
])
const resetLimits = rateLimit([
  { name: 'reset:ip', limit: 20, windowMs: 60 * MINUTE, key: clientIp }
])
/**
 * Per IP only: the per-account, per-number and daily caps live in the use
 * case (RECOVERY_SEND_LIMITS) and count only requests that send a code, so a
 * mistyped number does not lock the person out.
 */
const recoveryStartLimits = rateLimit([
  { name: 'recovery-start-ip', limit: 20, windowMs: 60 * MINUTE, key: clientIp }
])
const recoveryVerifyLimits = rateLimit([
  { name: 'recovery-verify:ip', limit: 30, windowMs: 60 * MINUTE, key: clientIp }
])
const registerLimits = rateLimit([
  { name: 'register:ip', limit: 10, windowMs: 60 * MINUTE, key: clientIp }
])
const handoffLimits = rateLimit([
  { name: 'handoff:ip', limit: 30, windowMs: 15 * MINUTE, key: clientIp }
])

router.post('/', (req, res) => authController.login(req, res))
router.post('/google', googleLimits, (req, res) => authController.loginWithGoogle(req, res))
router.post('/identity/start', brokerStartLimits, (req, res) => authController.identityStart(req, res))
router.post('/identity/complete', brokerPollLimits, (req, res) => authController.identityComplete(req, res))
router.post('/dev', (req, res) => authController.loginDev(req, res))
router.post('/password', loginLimits, (req, res) => authController.loginWithPassword(req, res))
router.post('/password/forgot', forgotLimits, (req, res) => authController.forgotPassword(req, res))
router.get('/password/recovery-options', (req, res) => authController.passwordRecoveryOptions(req, res))
router.post('/password/whatsapp/start', recoveryStartLimits, (req, res) => authController.startWhatsappRecovery(req, res))
router.post('/password/whatsapp/verify', recoveryVerifyLimits, (req, res) => authController.verifyWhatsappRecovery(req, res))
router.post('/password/reset/check', resetLimits, (req, res) => authController.checkResetToken(req, res))
router.post('/password/reset', resetLimits, (req, res) => authController.resetPassword(req, res))
router.post('/register', registerLimits, (req, res) => authController.register(req, res))
const linkLimits = rateLimit([
  { name: 'link:ip', limit: 20, windowMs: 15 * MINUTE, key: clientIp },
  { name: 'link:email', limit: 8, windowMs: 15 * MINUTE, key: bodyEmail }
])
const switchLimits = rateLimit([
  { name: 'switch:ip', limit: 60, windowMs: 15 * MINUTE, key: clientIp },
  // Step-up may carry the target's password: same budget as a login per account.
  { name: 'switch:target', limit: 8, windowMs: 15 * MINUTE, key: (req) => String((req.body as { userId?: unknown } | undefined)?.userId ?? '') || null }
])
const accountSecurityLimits = rateLimit([
  { name: 'account-security:ip', limit: 30, windowMs: 15 * MINUTE, key: clientIp }
])

// Seguridad de la propia cuenta, con la sesión abierta.
router.get('/account/security', (req, res) => accountSecurity.view(req, res))
router.post('/account/password-token', accountSecurityLimits, (req, res) => accountSecurity.issuePasswordToken(req, res))

// Linked accounts (same person): authenticated with the caller's access token.
router.get('/links', (req, res) => authController.listLinks(req, res))
router.post('/links/google', linkLimits, (req, res) => authController.linkWithGoogle(req, res))
router.post('/links/password', linkLimits, (req, res) => authController.linkWithPassword(req, res))
router.post('/links/unlink', linkLimits, (req, res) => authController.unlinkAccount(req, res))
router.post('/switch', switchLimits, (req, res) => authController.switchAccount(req, res))
router.post('/handoff', handoffLimits, (req, res) => authController.issueDesktopHandoff(req, res))
router.post('/handoff/redeem', handoffLimits, (req, res) => authController.redeemDesktopHandoff(req, res))
router.post('/refresh', (req, res) => authController.refresh(req, res))
router.post('/logout', (req, res) => authController.logout(req, res))

export default router
