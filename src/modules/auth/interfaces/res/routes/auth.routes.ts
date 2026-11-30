import { Router } from 'express'

import { bodyEmail, clientIp, rateLimit } from '../../../../../shared/infrastructure/security/rate-limiter'
import { AuthController } from '../controllers/auth.controller'

const router = Router()
const authController = new AuthController()

const MINUTE = 60_000

/** Brute force / abuse limits per IP and per email (in-memory, per instance). */
const loginLimits = rateLimit([
  { name: 'login:ip', limit: 20, windowMs: 15 * MINUTE, key: clientIp },
  { name: 'login:email', limit: 8, windowMs: 15 * MINUTE, key: bodyEmail }
])

const forgotLimits = rateLimit([
  { name: 'forgot:ip', limit: 10, windowMs: 60 * MINUTE, key: clientIp },
  { name: 'forgot:email', limit: 5, windowMs: 60 * MINUTE, key: bodyEmail }
])

const resetLimits = rateLimit([
  { name: 'reset:ip', limit: 20, windowMs: 60 * MINUTE, key: clientIp }
])

const registerLimits = rateLimit([
  { name: 'register:ip', limit: 10, windowMs: 60 * MINUTE, key: clientIp }
])

router.post('/', (req, res) => authController.login(req, res))
router.post('/google', loginLimits, (req, res) => authController.loginWithGoogle(req, res))
router.post('/dev', (req, res) => authController.loginDev(req, res))
router.post('/password', loginLimits, (req, res) => authController.loginWithPassword(req, res))
router.post('/password/forgot', forgotLimits, (req, res) => authController.forgotPassword(req, res))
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

// Linked accounts (same person): authenticated with the caller's access token.
router.get('/links', (req, res) => authController.listLinks(req, res))
router.post('/links/google', linkLimits, (req, res) => authController.linkWithGoogle(req, res))
router.post('/links/password', linkLimits, (req, res) => authController.linkWithPassword(req, res))
router.post('/links/unlink', linkLimits, (req, res) => authController.unlinkAccount(req, res))
router.post('/switch', switchLimits, (req, res) => authController.switchAccount(req, res))
router.post('/refresh', (req, res) => authController.refresh(req, res))
router.post('/logout', (req, res) => authController.logout(req, res))

export default router
