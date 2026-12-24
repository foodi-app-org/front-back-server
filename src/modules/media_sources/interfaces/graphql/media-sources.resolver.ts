import type { Request } from 'express'

import { hasPermission } from '../../../../shared/infrastructure/authorization/permission-catalog'
import type { GraphQLContext } from '../../../../shared/types/context'
import type { SecurityEventType } from '../../../auth/domain/ports/security-audit.port'
import { AuthCollaborators } from '../../../auth/infrastructure/services'
import type { ConnectionView, MediaSourcesService } from '../../application/media-sources.service'
import { type MediaProvider, MediaSourceError } from '../../domain/media-source'
import { MediaSourcesServiceFactory } from '../../main/media-sources.factory'

interface ProviderArgs { provider: MediaProvider }

/** The store comes from the membership verified by the authorization layer, not from the header. */
const sessionOf = (context: GraphQLContext): { storeId: string, userId: string } => {
  const storeId = context.access?.idStore
  const userId = context.User?.id

  if (!storeId || !userId) throw new Error('Store membership is required')

  return { storeId, userId: String(userId) }
}
const serviceOf = (context: GraphQLContext, provider: MediaProvider): MediaSourcesService =>
  MediaSourcesServiceFactory(sessionOf(context).storeId, provider)
const connectionOf = (context: GraphQLContext, view: ConnectionView) => ({
  ...view,
  connectedAt: view.connectedAt?.toISOString() ?? null,
  canManage: Boolean(context.access && hasPermission(context.access.permissions, 'settings', 'update'))
})
/** Expected failures are part of the answer; anything else follows the normal error path. */
const answer = async <T extends object>(empty: T, task: () => Promise<T>): Promise<T & { success: boolean, message: string, reason: string | null }> => {
  try {
    return { ...await task(), success: true, message: 'OK', reason: null }
  } catch (error) {
    if (!(error instanceof MediaSourceError)) throw error

    return { ...empty, success: false, message: error.message, reason: error.code }
  }
}
const audit = async (context: GraphQLContext, type: SecurityEventType, provider: MediaProvider): Promise<void> => {
  const { storeId, userId } = sessionOf(context)

  await AuthCollaborators.audit.record({ type, userId, actorId: userId, idStore: storeId, ip: context.req?.ip ?? null, metadata: { provider } })
}
const returnOriginOf = (req: Request): string =>
  (req as Request & { posLanOrigin?: string }).posLanOrigin ?? req.get('origin') ?? ''

export const mediaSourcesResolvers = {
  Query: {
    mediaSourceConnection: async (_: unknown, { provider }: ProviderArgs, context: GraphQLContext) =>
      connectionOf(context, await serviceOf(context, provider).connection()),
    mediaSourceItems: async (_: unknown, args: ProviderArgs & { after?: string | null, refresh?: boolean | null }, context: GraphQLContext) =>
      await answer({ account: null, items: [], nextCursor: null } as object, async () =>
        await serviceOf(context, args.provider).page(args.after || null, args.refresh === true))
  },
  Mutation: {
    startMediaSourceConnection: async (
      _: unknown, { provider, desktop }: ProviderArgs & { desktop?: { callbackUrl: string, callbackSecret: string } | null }, context: GraphQLContext
    ) => await answer({ transactionId: null, authorizationUrl: null } as object, async () =>
      await serviceOf(context, provider).startAuthorization(sessionOf(context).userId, {
        returnOrigin: returnOriginOf(context.req), ...(desktop ? { callbackUrl: desktop.callbackUrl, callbackSecret: desktop.callbackSecret } : {})
      })),
    completeMediaSourceConnection: async (
      _: unknown, { provider, transactionId, assertion }: ProviderArgs & { transactionId: string, assertion: string }, context: GraphQLContext
    ) => await answer({ data: null } as object, async () => {
      const view = await serviceOf(context, provider).completeAuthorization(sessionOf(context).userId, transactionId, assertion)

      await audit(context, 'MEDIA_SOURCE_CONNECTED', provider)

      return { data: connectionOf(context, view) }
    }),
    disconnectMediaSource: async (_: unknown, { provider }: ProviderArgs, context: GraphQLContext) =>
      await answer({ data: null } as object, async () => {
        const view = await serviceOf(context, provider).disconnect()

        await audit(context, 'MEDIA_SOURCE_DISCONNECTED', provider)

        return { data: connectionOf(context, view) }
      })
  }
}
