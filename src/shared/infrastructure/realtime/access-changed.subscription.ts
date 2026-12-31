import {
  GraphQLError,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLString
} from 'graphql'
import { type PubSub, withFilter } from 'graphql-subscriptions'

import { JwtTokenService } from '../../../modules/auth/infrastructure/services/jwt-token.service'
import { type AccessEvent, accessTopic } from './access-events'

interface SocketContext {
  pubsub: PubSub
  connectionParams?: { authorization?: string, restaurant?: string }
  /** Hash of the browser's device cookie, read from the WebSocket handshake (null when none). */
  deviceSecretHash?: string | null
}

/** Authenticated user of the socket (access token, not refresh). */
export const socketUserId = (connectionParams?: { authorization?: string }): string => {
  const token = connectionParams?.authorization?.replace(/^Bearer\s+/i, '').trim()

  if (!token) {
    throw new GraphQLError('Token no proporcionado', { extensions: { code: 'UNAUTHENTICATED' } })
  }

  try {
    const claims = new JwtTokenService().verify<{ sub?: string, type?: string }>(token)

    if (!claims?.sub || claims.type === 'refresh') throw new Error('invalid')

    return claims.sub
  } catch {
    throw new GraphQLError('Token inválido o expirado', { extensions: { code: 'UNAUTHENTICATED' } })
  }
}

/** Temporary session id carried by the socket token (null for global sessions). */
export const socketSessionId = (connectionParams?: { authorization?: string }): string | null => {
  const token = connectionParams?.authorization?.replace(/^Bearer\s+/i, '').trim()

  if (!token) return null
  try {
    const claims = new JwtTokenService().verify<{ sid?: unknown }>(token)

    return typeof claims?.sid === 'string' ? claims.sid : null
  } catch {
    return null
  }
}

const accessChangedType = new GraphQLObjectType({
  name: 'AccessChangedEvent',
  fields: {
    idStore: { type: new GraphQLNonNull(GraphQLString) },
    kind: { type: new GraphQLNonNull(GraphQLString), description: 'REVOKED | CHANGED' },
    reason: { type: new GraphQLNonNull(GraphQLString) },
    message: { type: new GraphQLNonNull(GraphQLString) },
    at: { type: new GraphQLNonNull(GraphQLString) }
  }
})
/**
 * accessChanged(storeId): access events of the socket user in that store.
 * Users only receive their own events (topic per user id from the JWT).
 */
const filtered = withFilter(
    (_root?: unknown, _args?: { storeId: string }, context?: SocketContext) => {
      const userId = socketUserId(context?.connectionParams)

      if (!context?.pubsub) throw new GraphQLError('PubSub no disponible', { extensions: { code: 'INTERNAL_SERVER_ERROR' } })

      // graphql-subscriptions 3 typing differs from withFilter's ResolverFn.
      return context.pubsub.asyncIterableIterator(accessTopic(userId)) as unknown as AsyncIterator<unknown>
    },
    (payload?: unknown, args?: { storeId: string }, context?: SocketContext) => {
      const event = (payload as { accessChanged?: AccessEvent } | undefined)?.accessChanged

      if (!event || !args?.storeId) return false
      // A revoked device ends every session of that browser, whatever store it is working in.
      if (event.deviceSecretHash) return event.deviceSecretHash === context?.deviceSecretHash
      if (event.idStore !== args.storeId) return false

      // Session-scoped events (temporary session revoked) reach only that session.
      return !event.sessionId || event.sessionId === socketSessionId(context?.connectionParams)
    }
)

export const accessChanged = {
  type: new GraphQLNonNull(accessChangedType),
  args: { storeId: { type: new GraphQLNonNull(GraphQLString) } },
  /**
   * Validates the token eagerly: withFilter defers its resolver until the
   * first event, which would let unauthenticated sockets subscribe.
   */
  subscribe: (root: unknown, args: { storeId: string }, context: SocketContext, info?: unknown) => {
    socketUserId(context?.connectionParams)

    return filtered(root, args, context, info as never)
  }
}
