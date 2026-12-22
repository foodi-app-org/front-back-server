import type { GraphQLContext } from '@shared/types/context'
import { GraphQLError } from 'graphql'

import { clientDeviceName, parseExtendedUserAgent } from '../../../../shared/utils/deviceInfo.utils'
import { pubsubAccessEvents } from '../../../../shared/infrastructure/realtime/access-events'
import { DevicePairingError } from '../../domain/device-pairing'
import { devicePairing } from '../../main/device-pairing.factory'
import { deviceOriginOf, isServerAddress } from '../http/device-origin'

const CODES: Record<DevicePairingError['code'], string> = {
  INVALID_CODE: 'BAD_USER_INPUT',
  INVALID_INPUT: 'BAD_USER_INPUT',
  NOT_FOUND: 'NOT_FOUND',
  DEVICE_NOT_PAIRED: 'DEVICE_NOT_PAIRED',
  SELF_LOCKOUT: 'DEVICE_SELF_LOCKOUT',
  FORBIDDEN: 'FORBIDDEN'
}
/** Pairing errors keep their (customer-facing) message; anything else is logged and hidden. */
const run = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof DevicePairingError) throw new GraphQLError(error.message, { extensions: { code: CODES[error.code] } })
    if (error instanceof GraphQLError) throw error
    console.error(`${label}:`, error)
    throw new GraphQLError('No fue posible completar la operación con dispositivos.', { extensions: { code: 'INTERNAL_SERVER_ERROR' } })
  }
}
const storeOf = (context: GraphQLContext): string => {
  const idStore = context?.access?.idStore ?? context?.restaurant ?? ''

  if (!idStore) throw new GraphQLError('Comercio no encontrado', { extensions: { code: 'FORBIDDEN' } })

  return idStore
}
const actorOf = (context: GraphQLContext): string => {
  const id = context?.User?.id

  if (!id) throw new GraphQLError('Sesión requerida', { extensions: { code: 'UNAUTHENTICATED' } })

  return String(id)
}
const readable = (userAgent: string | null): string | null =>
  userAgent ? clientDeviceName(parseExtendedUserAgent(userAgent)) : null
const settingsOf = async (idStore: string, context: GraphQLContext) => {
  const status = await devicePairing().status(idStore, deviceOriginOf(context.req))

  return { requirePairing: status.required, isServer: status.isServer, currentPaired: status.paired && !status.isServer }
}

export const devicePairingResolvers = {
  Query: {
    mainComputer: async (_: unknown, __: unknown, context: GraphQLContext) => await run('mainComputer', async () => ({
      current: deviceOriginOf(context.req).isServer,
      users: await devicePairing().mainComputerUsers(storeOf(context), isServerAddress)
    })),
    pairedDevices: async (_: unknown, __: unknown, context: GraphQLContext) => await run('pairedDevices', async () => {
      const idStore = storeOf(context)
      const service = devicePairing()
      const [devices, current] = await Promise.all([service.list(idStore), service.deviceOf(idStore, deviceOriginOf(context.req))])
      const active = await service.activeUsers(idStore, devices.filter(device => !device.revokedAt).map(device => device.id))

      return devices.map(device => ({
        ...device,
        userAgent: readable(device.userAgent),
        // IPv4 seen through a dual-stack socket arrives as ::ffff:a.b.c.d.
        lastIp: device.lastIp?.replace(/^::ffff:/, '') ?? null,
        current: device.id === current?.id,
        activeUsers: active.get(device.id) ?? []
      }))
    }),
    devicePairingSettings: async (_: unknown, __: unknown, context: GraphQLContext) =>
      await run('devicePairingSettings', async () => await settingsOf(storeOf(context), context))
  },
  Mutation: {
    createDevicePairingCode: async (_: unknown, __: unknown, context: GraphQLContext) =>
      await run('createDevicePairingCode', async () =>
        await devicePairing().createCode(storeOf(context), actorOf(context), deviceOriginOf(context.req).ip)),
    renamePairedDevice: async (_: unknown, args: { id: string, name: string }, context: GraphQLContext) =>
      await run('renamePairedDevice', async () => {
        await devicePairing().rename(storeOf(context), String(args.id), args.name, actorOf(context))

        return true
      }),
    revokePairedDevice: async (_: unknown, args: { id: string }, context: GraphQLContext) =>
      await run('revokePairedDevice', async () => {
        const idStore = storeOf(context)
        const revoked = await devicePairing().revoke(idStore, String(args.id), actorOf(context))

        // Real time: the revoked browser leaves now (sessions already ended server side).
        if (revoked.secretHash) {
          const events = pubsubAccessEvents(context.pubsub)

          await Promise.all(revoked.userIds.map(async userId => {
            await events.publish({ userId, idStore, kind: 'REVOKED', reason: 'DEVICE_REVOKED', deviceSecretHash: revoked.secretHash })
          }))
        }

        return true
      }),
    setDevicePairingRequired: async (_: unknown, args: { required: boolean }, context: GraphQLContext) =>
      await run('setDevicePairingRequired', async () => {
        const idStore = storeOf(context)

        await devicePairing().setRequired(idStore, Boolean(args.required), actorOf(context), deviceOriginOf(context.req))

        return await settingsOf(idStore, context)
      })
  }
}
