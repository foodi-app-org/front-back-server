import {
 type Request, type Response, Router
} from 'express'
import { GraphQLError } from 'graphql'
import { PubSub } from 'graphql-subscriptions'

import { enforcePolicy, enforceTemporaryScope } from '../../../../shared/infrastructure/authorization/authorize'
import { enforceFeatureGate } from '../../../../shared/infrastructure/authorization/feature-gates'
import { QUERY_POLICIES } from '../../../../shared/infrastructure/authorization/operation-policies'
import { context as graphqlContext } from '../../../../shared/infrastructure/graphql/context'
import {
 clientIp, rateLimit, RateLimiter
} from '../../../../shared/infrastructure/security/rate-limiter'
import {
 isMediaProvider, MediaSourceError, type MediaSourceErrorCode
} from '../../domain/media-source'
import { MediaSourcesServiceFactory } from '../../main/media-sources.factory'

const STATUS: Partial<Record<MediaSourceErrorCode, number>> = {
  INVALID_INPUT: 400, NOT_FOUND: 404, NOT_A_PHOTO: 415, INVALID_IMAGE: 415, IMAGE_TOO_LARGE: 413, RATE_LIMITED: 429, BUSY: 429
}
const AUTH_STATUS: Record<string, number> = { UNAUTHENTICATED: 401, SESSION_EXPIRED: 401 }
const pubsub = new PubSub()
const imageLimits = rateLimit([{ name: 'media-source-image:ip', limit: 120, windowMs: 10 * 60_000, key: clientIp }], new RateLimiter())
const fail = (res: Response, error: unknown): void => {
  if (res.headersSent || res.destroyed) return
  if (error instanceof MediaSourceError) {
    res.status(STATUS[error.code] ?? 409).json({ success: false, code: error.code, error: error.message })

    return
  }
  if (error instanceof GraphQLError) {
    const code = String(error.extensions?.code ?? 'FORBIDDEN')

    res.status(AUTH_STATUS[code] ?? 403).json({ success: false, code, error: error.message })

    return
  }
  console.error('[media-sources]', error instanceof Error ? error.name : 'unknown')
  res.status(500).json({ success: false, code: 'INTERNAL', error: 'No se pudo traer la fotografía. Inténtalo de nuevo.' })
}
const router = Router()

/**
 * GET /api/media-sources/:provider/assets/:assetId/image
 * Verified bytes of one photo. GraphQL cannot carry binary data; session, store membership and
 * permissions are the same as in GraphQL (same context, policy and feature gate as `mediaSourceItems`).
 */
router.get('/:provider/assets/:assetId/image', imageLimits, async (req: Request, res: Response) => {
  const controller = new AbortController()

  // The user closed the gallery or left: stop the download.
  res.on('close', () => { if (!res.writableFinished) controller.abort() })
  try {
    const context = await graphqlContext({ req, res, pubsub })

    enforceTemporaryScope('mediaSourceItems', QUERY_POLICIES.mediaSourceItems, context)
    await enforcePolicy(QUERY_POLICIES.mediaSourceItems, context)
    await enforceFeatureGate('mediaSourceItems', context)
    const { provider, assetId } = req.params

    if (!isMediaProvider(provider) || !context.access) throw new MediaSourceError('INVALID_INPUT')
    const image = await MediaSourcesServiceFactory(context.access.idStore, provider).image(assetId, controller.signal)

    res.status(200).set({
      'Content-Type': image.mimeType,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'default-src \'none\'; sandbox'
    }).send(image.bytes)
  } catch (error) {
    fail(res, error)
  }
})

export default router
