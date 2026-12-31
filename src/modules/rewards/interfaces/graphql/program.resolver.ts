import { GraphQLError } from 'graphql'
import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import type { GraphQLContext } from '@shared/types/context'

import {
 featureView, profileView, type SyncView
} from '../../application/profile-view'
import type { RevocationReason } from '../../application/program-service'
import { LIFETIME_METRIC_LABELS, LIFETIME_METRICS } from '../../domain/lifetime-metrics'
import { isCentralRewardsAvailable } from '../../infrastructure/central-wallet.factory'
import { createRewardsAchievementsRunner, createRewardsProgramService } from '../../infrastructure/program.factory'
import { parseSyncLinks } from '../../infrastructure/sync/sync-client'
import { authorizedRewardWriter } from './rewards-access'

const memberStore = (context: GraphQLContext): string => {
  const actor = sessionActor(context)
  const storeId = (context as { access?: { idStore?: string } }).access?.idStore ?? actor.storeId

  if (!storeId || actor.storeId !== storeId) throw new GraphQLError('Comercio inválido', { extensions: { code: 'FORBIDDEN' } })

  return storeId
}
const parseJson = (value: string): unknown => {
  if (typeof value !== 'string' || value.length > 200_000) throw new GraphQLError('Definición inválida', { extensions: { code: 'BAD_USER_INPUT' } })
  try { return JSON.parse(value) } catch { throw new GraphQLError('JSON inválido', { extensions: { code: 'BAD_USER_INPUT' } }) }
}

async function syncState(storeId: string, service: ReturnType<typeof createRewardsProgramService>): Promise<SyncView> {
  if (isCentralRewardsAvailable()) return { status: 'CENTRAL', pending: 0, quarantined: 0, capturedThrough: null }
  let linked = false

  try { linked = parseSyncLinks(process.env.REWARDS_SYNC_LINKS).some(link => link.storeId === storeId) } catch { linked = false }
  if (!linked) return { status: 'NOT_LINKED', pending: 0, quarantined: 0, capturedThrough: null }

  return service.read(async tx => {
    const [row] = await tx.query<{ pending: number; quarantined: number; failing: number }>(`SELECT
        SUM(CASE WHEN "ackedAt" IS NULL THEN 1 ELSE 0 END) AS "pending",
        SUM(CASE WHEN "ackStatus"='QUARANTINED' THEN 1 ELSE 0 END) AS "quarantined",
        SUM(CASE WHEN "ackedAt" IS NULL AND "attempts">0 THEN 1 ELSE 0 END) AS "failing"
      FROM ${tx.table('rewards_sync_outbox')} WHERE "idStore"=:store`, { store: storeId })
    const [cursor] = await tx.query<{ capturedThrough: string | null }>(`SELECT "capturedThrough" FROM ${tx.table('rewards_sync_cursor')} WHERE "idStore"=:store`, { store: storeId })
    const pending = Number(row?.pending ?? 0)
    const status = Number(row?.failing ?? 0) > 0 ? 'ERROR' : pending > 0 ? 'PENDING' : 'SYNCED'

    return { status, pending, quarantined: Number(row?.quarantined ?? 0), capturedThrough: cursor?.capturedThrough ?? null }
  })
}

async function loadProfile(storeId: string) {
  const service = createRewardsProgramService(storeId)

  await service.ready()
  const snapshot = await service.read(tx => service.snapshot(tx))

  return profileView(storeId, snapshot, await syncState(storeId, service))
}

const platform = (context: GraphQLContext) => {
  const actor = authorizedRewardWriter(context, 'platform')

  return { actor, service: createRewardsProgramService(actor.storeId) }
}

export const programResolvers = {
  Query: {
    rewardsProfile: (_: unknown, __: unknown, context: GraphQLContext) =>
      loadProfile(requirePermission(context, 'settings', 'read').idStore),
    rewardsFeatureAccess: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const storeId = memberStore(context)
      const service = createRewardsProgramService(storeId)

      await service.ready()
      const snap = await service.read(tx => service.snapshot(tx))

      return {
        storeId,
        features: snap.features.map(f => featureView(f, snap.program.definition)),
        notifications: snap.notifications.map(n => ({ id: n.id, kind: n.kind, payload: n.payloadJson, createdAt: n.createdAt }))
      }
    },
    rewardsProgramDraft: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const { service } = platform(context)

      await service.ready()
      const latest = await service.read(tx => service.latestProgram(tx))

      if (!latest) throw new GraphQLError('Programa no disponible', { extensions: { code: 'NOT_FOUND' } })

      return { version: latest.version, source: latest.source, publishedAt: latest.publishedAt, definitionJson: JSON.stringify(latest.definition), metrics: [...LIFETIME_METRICS.keys()],
        metricCatalog: [...LIFETIME_METRICS].map(([key, def]) => ({ key, unit: def.unit, label: LIFETIME_METRIC_LABELS[key] ?? key })) }
    },
    previewRewardsProgram: (_: unknown, args: { definitionJson: string }, context: GraphQLContext) =>
      platform(context).service.preview(parseJson(args.definitionJson))
  },
  Mutation: {
    acknowledgeRewardsNotification: (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const storeId = memberStore(context)

      return createRewardsProgramService(storeId).acknowledge(args.id, sessionActor(context).id)
    },
    refreshRewardsProgress: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const storeId = requirePermission(context, 'settings', 'read').idStore

      await createRewardsAchievementsRunner(storeId).run(true)

      return loadProfile(storeId)
    },
    publishRewardsProgram: (_: unknown, args: { definitionJson: string; expectedVersion: number; idempotencyKey: string }, context: GraphQLContext) => {
      const { actor, service } = platform(context)

      return service.publish(parseJson(args.definitionJson), args.expectedVersion, args.idempotencyKey, actor.id)
    },
    revokeRewardsEntitlement: (_: unknown, args: { featureKey: string; reason: string }, context: GraphQLContext) => {
      const { actor, service } = platform(context)

      if (!['FRAUD_CONFIRMED', 'EXPLICIT_CONDITIONS', 'ADMIN_REVIEW'].includes(args.reason)) {
        throw new GraphQLError('Motivo inválido', { extensions: { code: 'BAD_USER_INPUT' } })
      }

      return service.revokeEntitlement(args.featureKey, actor.id, args.reason as RevocationReason)
    }
  }
}
