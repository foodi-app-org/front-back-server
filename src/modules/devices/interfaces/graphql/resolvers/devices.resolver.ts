/* eslint-disable no-restricted-imports */
import { GraphQLContext } from '../../../../../shared/types/context'
import { clientDeviceName, parseExtendedUserAgent } from '../../../../../shared/utils/deviceInfo.utils'
import { DeviceServicesFactory } from '../../../infrastructure/services'
import { DeviceUserInput, deviceUserSchema } from '../../../infrastructure/validators'

export const deviceUserResolvers = {
  Query: {
    getDeviceUsers: async (_: unknown, _args: { userId: string }, context: GraphQLContext) => {
      const deviceServices = DeviceServicesFactory(context.restaurant ?? '')
      return await deviceServices.getAll.execute()
    }
  },
  Mutation: {
    newRegisterDeviceUser: async (
      _: unknown,
      args: { input: DeviceUserInput },
      context: GraphQLContext
    ) => {
      // 1. Validar input
      const { error, value } = deviceUserSchema.validate(args.input)
      if (error) {
        return {
          success: false,
          data: null,
          message: 'Validation error',
          errors: error.details.map(e => ({
            message: e.message,
            path: e.path,
            type: e.type,
            context: e.context
          }))
        }
      }

      // 2. Client details from its own User-Agent and address (never the server's).
      const userAgent = String(context?.req?.headers?.['user-agent'] ?? '')
      const ip = context?.req?.ip ?? context?.req?.socket?.remoteAddress ?? undefined
      const client = parseExtendedUserAgent(userAgent, ip)
      const known = (text?: string | null): string | null => (text && text !== 'Unknown' ? text : null)

      const deviceServices = DeviceServicesFactory(context.restaurant ?? '')

      try {
        // 3. The browser fingerprint sent by the client identifies the device ("Dispositivo actual").
        const dto = {
          userId: context.User?.id ?? null,
          deviceId: value.deviceId,
          deviceName: value.deviceName ?? clientDeviceName(client),
          type: value.type ?? client.device,
          shortName: known(client.short_name),
          locationFormat: value.locationFormat ?? null,
          platform: known(client.platform),
          version: known(client.version),
          family: known(client.family),
          os: known(client.os),
          model: known(client.model),
          ip: client.ip ?? null,
          isBot: client.isBot,
          dState: value.dState ?? 0
        }

        const data = await deviceServices.create.execute(dto)

        return {
          success: true,
          message: 'DeviceUser registered successfully',
          data,
          errors: []
        }
      } catch (err) {
        const errorMessage =
          typeof err === 'object' && err !== null && 'message' in err && typeof (err as Error).message === 'string'
            ? (err as Error).message
            : 'Error while registering DeviceUser'

        return {
          success: false,
          message: errorMessage,
          data: null,
          errors: [
            {
              message: errorMessage,
              path: [],
              type: 'INTERNAL_ERROR',
              context: err
            }
          ]
        }
      }
    }
  }
}
