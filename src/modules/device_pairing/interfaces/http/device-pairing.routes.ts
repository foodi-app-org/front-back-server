import {
 type Request, type Response,Router
} from 'express'

import { isValidStoreId } from '../../../../shared/infrastructure/authorization/access-resolver'
import { clientIp, rateLimit } from '../../../../shared/infrastructure/security/rate-limiter'
import { REFRESH_COOKIE_NAME } from '../../../auth/interfaces/res/cookies/refresh-token.cookie'
import { DevicePairingError } from '../../domain/device-pairing'
import { devicePairing, familyOfRefreshToken } from '../../main/device-pairing.factory'
import { announceDevicePaired } from '../../infrastructure/realtime/device-paired'
import { deviceOriginOf, setDeviceCookie } from './device-origin'

const MINUTE = 60_000
/** Codes are 8 characters over 31 symbols: few attempts per address keep guessing out of reach. */
const pairLimits = rateLimit([{ name: 'device-pair:ip', limit: 10, windowMs: 10 * MINUTE, key: clientIp }])
const statusLimits = rateLimit([{ name: 'device-status:ip', limit: 120, windowMs: 15 * MINUTE, key: clientIp }])
const STATUS: Record<DevicePairingError['code'], number> = {
  INVALID_CODE: 400,
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  DEVICE_NOT_PAIRED: 403,
  SELF_LOCKOUT: 409,
  FORBIDDEN: 403
}
const fail = (res: Response, error: unknown): void => {
  if (error instanceof DevicePairingError) {
    res.status(STATUS[error.code]).json({ success: false, code: error.code, error: error.message })

    return
  }
  console.error('[device-pairing]', error instanceof Error ? error.message : error)
  res.status(500).json({ success: false, code: 'INTERNAL', error: 'No fue posible vincular el dispositivo.' })
}
const router = Router()

/**
 * POST /api/auth/devices/pair  { code, name? }
 * Redeemed by the device being admitted (no session). The secret goes only into the HttpOnly cookie.
 */
router.post('/pair', pairLimits, async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const { device, secret, codeId } = await devicePairing().pair({ code: body.code, name: body.name, origin: deviceOriginOf(req) })

    setDeviceCookie(res, secret)
    // Pairing from a browser that is already signed in (e.g. an employee entering the store): that
    // session is now this device's one. Best effort: pairing already succeeded.
    try {
      const familyId = await familyOfRefreshToken((req as Request & { cookies?: Record<string, string> }).cookies?.[REFRESH_COOKIE_NAME])

      if (familyId) await devicePairing().linkSession(device.id, { familyId })
    } catch (error) {
      console.error('[device-pairing] link on pair:', error instanceof Error ? error.message : error)
    }
    // Real time: the screen showing this code hides it.
    announceDevicePaired({ storeId: device.idStore, codeId, deviceId: device.id, deviceName: device.name })
    res.status(200).json({ success: true, data: { id: device.id, name: device.name, idStore: device.idStore } })
  } catch (error) {
    fail(res, error)
  }
})

/**
 * GET /api/auth/devices/status?idStore=…
 * Whether this device may sign in to the store (login and access pages ask before showing the form).
 */
router.get('/status', statusLimits, async (req: Request, res: Response) => {
  try {
    const idStore = req.query.idStore

    if (!isValidStoreId(idStore)) {
      const origin = deviceOriginOf(req)

      res.status(200).json({ success: true, data: { isServer: origin.isServer, required: false, paired: false, deviceName: null } })

      return
    }
    res.status(200).json({ success: true, data: await devicePairing().status(idStore, deviceOriginOf(req)) })
  } catch (error) {
    fail(res, error)
  }
})

export default router
