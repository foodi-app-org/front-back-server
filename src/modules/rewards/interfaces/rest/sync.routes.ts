import { type Request, type Response,Router } from 'express'
import { isTenantSchemaOutdated } from '@shared/infrastructure/db/sequelize/migrations/tenant-runner'
import { listStoreIds } from '@shared/infrastructure/db/sequelize/store-ids'
import { clientIp, rateLimit } from '@shared/infrastructure/security/rate-limiter'

import { RewardsSyncInbox, SyncAuthenticationError } from '../../application/sync-inbox'
import { isSyncId, SYNC_MAX_BATCH } from '../../domain/sync-events'
import { isCentralRewardsAvailable } from '../../infrastructure/central-wallet.factory'
import { createRewardsRepository } from '../../infrastructure/sqlite-repository'

const MINUTE = 60_000
const bodyInstallation = (req: Request): string | null => {
  const id = (req.body as { installationId?: unknown } | undefined)?.installationId

  return isSyncId(id) ? `installation:${id}` : null
}

export type SyncHandlerDeps = {
  available: () => boolean
  storeExists: (idStore: string) => Promise<boolean>
  inbox: (idStore: string) => Pick<RewardsSyncInbox, 'accept' | 'status'>
}

const defaultDeps: SyncHandlerDeps = {
  available: isCentralRewardsAvailable,
  storeExists: async idStore => !isTenantSchemaOutdated(idStore) && (await listStoreIds()).includes(idStore),
  inbox: idStore => new RewardsSyncInbox(createRewardsRepository(idStore))
}

/** POST /api/rewards/sync/v1/batches. Acknowledgements are sent after the central commit. */
export function syncBatchHandler(deps: SyncHandlerDeps = defaultDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!deps.available()) { res.status(404).end()

 return }
    const auth = req.header('authorization') ?? ''
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    const body = (req.body ?? {}) as { merchantId?: unknown; installationId?: unknown; events?: unknown; watermark?: unknown }

    if (!isSyncId(body.merchantId) || !isSyncId(body.installationId) || !token) {
      res.status(401).json({ error: 'UNAUTHENTICATED' })

 return
    }
    if (!Array.isArray(body.events) || body.events.length > SYNC_MAX_BATCH) {
      res.status(400).json({ error: 'BATCH_INVALID' })

 return
    }
    try {
      if (!await deps.storeExists(body.merchantId)) { res.status(401).json({ error: 'UNAUTHENTICATED' })

 return }
      const acks = await deps.inbox(body.merchantId).accept({
        installationId: body.installationId, token, events: body.events,
        watermark: body.watermark && typeof body.watermark === 'object' ? body.watermark as never : null
      })

      res.status(200).json({ acks })
    } catch (error) {
      if (error instanceof SyncAuthenticationError) { res.status(401).json({ error: 'UNAUTHENTICATED' })

 return }
      console.warn('[rewards-sync] batch failed', { store: body.merchantId, errorName: error instanceof Error ? error.message.slice(0, 60) : 'Error' })
      res.status(503).json({ error: 'RETRY' })
    }
  }
}

/** POST /api/rewards/sync/v1/status: official program and centrally confirmed achievements. */
export function syncStatusHandler(deps: SyncHandlerDeps = defaultDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!deps.available()) { res.status(404).end()

 return }
    const auth = req.header('authorization') ?? ''
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    const body = (req.body ?? {}) as { merchantId?: unknown; installationId?: unknown }

    if (!isSyncId(body.merchantId) || !isSyncId(body.installationId) || !token) { res.status(401).json({ error: 'UNAUTHENTICATED' })

 return }
    try {
      if (!await deps.storeExists(body.merchantId)) { res.status(401).json({ error: 'UNAUTHENTICATED' })

 return }
      res.status(200).json(await deps.inbox(body.merchantId).status(body.installationId, token))
    } catch (error) {
      if (error instanceof SyncAuthenticationError) { res.status(401).json({ error: 'UNAUTHENTICATED' })

 return }
      console.warn('[rewards-sync] status failed', { store: body.merchantId, errorName: error instanceof Error ? error.message.slice(0, 60) : 'Error' })
      res.status(503).json({ error: 'RETRY' })
    }
  }
}

const router = Router()

router.post('/v1/batches', rateLimit([
  { name: 'rewards-sync:installation', limit: 120, windowMs: MINUTE, key: bodyInstallation },
  { name: 'rewards-sync:ip', limit: 600, windowMs: MINUTE, key: clientIp }
]), syncBatchHandler())
router.post('/v1/status', rateLimit([
  { name: 'rewards-sync-status:installation', limit: 30, windowMs: MINUTE, key: bodyInstallation }
]), syncStatusHandler())

export default router
