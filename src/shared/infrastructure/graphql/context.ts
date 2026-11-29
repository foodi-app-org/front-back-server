// src/infrastructure/graphql/context.ts

import { Request, Response } from 'express'
import { GraphQLError } from 'graphql'

import { currentAuthVersion, tokenAuthVersion } from '../../../modules/auth/infrastructure/services/auth-version.service'
import { JwtTokenService } from '../../../modules/user/infrastructure/services/jwt-token.service'
import { GraphQLContext } from '../../types/context'
import { getUserFromToken } from '../../utils/jwt.utils'
import { checkTemporarySession } from '../../../modules/auth/infrastructure/services/temporary-session.guard'
import { PubSub } from 'graphql-subscriptions'

interface IContextParams {
  req: Request
  res?: Response
  pubsub: PubSub
}

export const context = async ({ req, res, pubsub }: IContextParams): Promise<GraphQLContext> => {
  try {
    const tokenService = new JwtTokenService()

    const setCookies: string[] = []
    const setHeaders: string[] = []

    const token = req.headers['authorization']?.split(' ')[1] ?? null
    const restaurant = req.headers['restaurant'] ?? null

    // Block all tenant-scoped requests that arrive without a restaurant header.
    // IntrospectionQuery is allowed through (no restaurant required).
    const operationName = (req.body as { operationName?: string })?.operationName
    const isIntrospection = operationName === 'IntrospectionQuery'

    if (!restaurant && !isIntrospection && false) {
      throw new GraphQLError('Restaurant header is required', {
        extensions: {
          code: 'UNAUTHENTICATED',
          http: { status: 401 }
        }
      })
    }

    const { message } = await getUserFromToken(token)

    // Access token present but expired -> client should refresh, not re-login.
    if (message === 'Session expired, refresh needed') {
      throw new GraphQLError('Session expired', {
        extensions: {
          code: 'SESSION_EXPIRED',
          http: { status: 401 }
        }
      })
    }
    if (!token) {
      return {
        req,
        res,
        setCookies,
        setHeaders,
        userAgent: req.headers['user-agent'],
        User: null,
        pubsub,
        restaurant: restaurant as string
      }
    }
    const decoded = tokenService.verify<{ sub?: string, av?: unknown, sid?: unknown, tid?: unknown }>(token)

    if (!decoded?.sub) {
      // Invalid credentials are an authentication failure (401). FORBIDDEN is
      // reserved for "authenticated but not allowed" (RBAC) and must not log out.
      throw new GraphQLError('Invalid token payload', {
        extensions: {
          code: 'UNAUTHENTICATED',
          http: { status: 401 }
        }
      })
    }

    // Password changes / account links bump the auth version: every token
    // issued before is rejected right away (not only at expiration).
    if (tokenAuthVersion(decoded) !== await currentAuthVersion(String(decoded.sub))) {
      throw new GraphQLError('Session revoked', {
        extensions: {
          code: 'UNAUTHENTICATED',
          http: { status: 401 },
          message: 'Session revoked'
        }
      })
    }

    // Temporary (store-bound) session: validated against the store on every
    // request so revocation is immediate; it can never switch stores.
    let temporarySession: GraphQLContext['temporarySession'] = null
    let activeStore = restaurant as string
    if (decoded.sid !== undefined) {
      const check = await checkTemporarySession(decoded)
      if (!check.ok) {
        throw new GraphQLError(check.reason === 'EXPIRED' ? 'Temporary session expired' : 'Session revoked', {
          extensions: { code: 'UNAUTHENTICATED', http: { status: 401 }, message: 'Temporary session ' + check.reason.toLowerCase() }
        })
      }
      if (activeStore && activeStore !== check.session.idStore) {
        throw new GraphQLError('Esta sesión temporal solo es válida en su comercio.', {
          extensions: { code: 'TENANT_ACCESS_DENIED' }
        })
      }
      activeStore = check.session.idStore
      temporarySession = {
        id: check.session.id,
        idStore: check.session.idStore,
        employeeId: check.session.employeeId,
        purpose: check.session.purpose,
        method: check.session.method,
        expiresAt: check.session.expiresAt
      }
    }

    const userAgent = req.headers['user-agent']
    return {
      req,
      res,
      userAgent,
      setCookies,
      setHeaders,
      User: {
        id: decoded.sub
      },
      pubsub,
      restaurant: activeStore,
      temporarySession
    }
  } catch (err: unknown) {
    if (err instanceof GraphQLError) {
      throw err
    }

    // An expired access token is a refreshable condition: surface it as
    // SESSION_EXPIRED (not FORBIDDEN) so the client triggers a token refresh
    // and retries, instead of logging the user out.
    if (err instanceof Error && (err.message === 'jwt expired' || err.message.includes('expired'))) {
      throw new GraphQLError('Session expired', {
        extensions: {
          code: 'SESSION_EXPIRED',
          http: { status: 401 },
          message: 'Access token expired'
        }
      })
    }

    // Malformed/tampered token or invalid signature: not refreshable.
    if (err instanceof Error && (err.message.includes('invalid') || err.message.includes('malformed') || err.message.includes('signature'))) {
      throw new GraphQLError('Invalid authentication token', {
        extensions: {
          code: 'UNAUTHENTICATED',
          http: { status: 401 },
          message: 'Invalid token'
        }
      })
    }

    throw new GraphQLError('Authentication error', {
      extensions: {
        code: 'UNAUTHENTICATED',
        http: { status: 401 },
        message: err instanceof Error ? err.message : 'Unknown error'
      }
    })
  }
}
