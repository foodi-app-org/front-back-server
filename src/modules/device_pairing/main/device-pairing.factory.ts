import { eventBus } from '../../../shared/infrastructure/event-bus'
import { clientDeviceName, parseExtendedUserAgent } from '../../../shared/utils/deviceInfo.utils'
import { hashRefreshToken } from '../../auth/application/use-cases/refresh-token.use-case'
import { AuthCollaborators, AuthServices } from '../../auth/infrastructure/services'
import { DevicePairingService } from '../application/device-pairing.service'
import type { DeviceOrigin } from '../domain/device-pairing'
import { SequelizeDevicePairingRepository } from '../infrastructure/db/sequelize/sequelize-device-pairing.repository'
import { EMPLOYEE_SIGNED_IN_EVENT, newEmployeeSignIn } from '../infrastructure/realtime/employee-sign-in'

let instance: DevicePairingService | null = null

/** Single instance per process: its short caches must be invalidated by the same object that writes. */
export const devicePairing = (): DevicePairingService => {
  instance ??= new DevicePairingService({
    repository: new SequelizeDevicePairingRepository(),
    audit: AuthCollaborators.audit,
    revokeFamily: async (familyId) => { await AuthCollaborators.refreshTokenRepository.revokeFamily(familyId, 'device_revoked') },
    revokeTemporarySession: async (sessionId, context) => {
      await AuthServices.revokeTemporarySession.execute({ id: sessionId }, { reason: 'DEVICE_REVOKED', actorId: context.actorId, idStore: context.idStore })
    },
    defaultName: (userAgent) => clientDeviceName(parseExtendedUserAgent(userAgent ?? ''))
  })

  return instance
}

/** Family of the browser's current refresh token (cookie sent to /api/auth/*), or null. */
export const familyOfRefreshToken = async (raw: string | null | undefined): Promise<string | null> => {
  if (!raw) return null
  const token = await AuthCollaborators.refreshTokenRepository.findByHash(hashRefreshToken(raw))

  return token && !token.revokedAt ? token.familyId : null
}

/**
 * Tells `idStore` that one of its employees entered it (signed in to it, or switched to it), and
 * from which device. Never for the store owner. Best effort: never blocks or fails the request.
 */
export const announceEmployeeEntry = async (input: {
  idStore: string
  isOwner: boolean
  user: { id: string, name?: string | null, email?: string | null }
  origin: DeviceOrigin
  via: 'SIGN_IN' | 'SWITCH'
}): Promise<void> => {
  if (input.isOwner || !input.idStore) return
  try {
    const service = devicePairing()
    const account = input.user.name || input.user.email ? null : await service.accountOf(input.user.id)
    const device = await service.describeDevice(input.idStore, input.origin)

    eventBus.publish({
      name: EMPLOYEE_SIGNED_IN_EVENT,
      occurredOn: new Date(),
      payload: newEmployeeSignIn({
        storeId: input.idStore,
        via: input.via,
        userId: input.user.id,
        name: input.user.name || account?.name || null,
        email: input.user.email || account?.email || null,
        deviceName: device.deviceName,
        paired: device.paired,
        ip: input.origin.ip ? input.origin.ip.replace(/^::ffff:/i, '') : null
      })
    })
  } catch (error) {
    console.error('[device-pairing] announce employee entry:', error instanceof Error ? error.message : error)
  }
}
