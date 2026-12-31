import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import type { GraphQLContext } from '@shared/types/context'
import { GraphQLError } from 'graphql'

import { createRewardChallenges } from '../../infrastructure/challenges.factory'
import { createRewardsProgress } from '../../infrastructure/progress.factory'
import { createSalesChallengeEvaluator } from '../../infrastructure/sales-challenge.factory'
import { campaignResolvers } from './campaigns.resolver'
import { coinWalletResolvers } from './coin-wallet.resolver'
import { levelResolvers } from './levels.resolver'
import { programResolvers } from './program.resolver'
import { authorizedRewardWriter } from './rewards-access'
import { syncResolvers } from './sync.resolver'

const parseRule = (value: string): unknown => {
  if (typeof value !== 'string' || value.length > 16000) throw new GraphQLError('Regla inválida', { extensions: { code: 'BAD_USER_INPUT' } })
  try { return JSON.parse(value) } catch { throw new GraphQLError('JSON de regla inválido', { extensions: { code: 'BAD_USER_INPUT' } }) }
}
const authorizedActor = (context: GraphQLContext, action: 'read' | 'update') => {
  const access = requirePermission(context, 'settings', action)

  if (action === 'update' && !access.isOwner) throw new GraphQLError('Solo el propietario puede administrar retos', { extensions: { code: 'FORBIDDEN' } })
  const actor = sessionActor(context)

  if (actor.storeId !== access.idStore) throw new GraphQLError('Comercio inválido', { extensions: { code: 'FORBIDDEN' } })

  return actor
}
const service = (context: GraphQLContext, action: 'read' | 'update') => {
  const actor = authorizedActor(context, action)

  return createRewardChallenges(actor.storeId, actor.id)
}
/**
 * Challenges grant XP, and XP drives the merchant level: the merchant cannot define thresholds, XP or
 * the operations that reward itself. Authoring and publishing belong to platform operators only.
 */
const authoring = (context: GraphQLContext) => {
  const actor = authorizedRewardWriter(context, 'platform')

  return createRewardChallenges(actor.storeId, actor.id)
}

export const rewardsResolvers = {
  Query: {
    ...coinWalletResolvers.Query,
    ...levelResolvers.Query,
    ...syncResolvers.Query,
    ...programResolvers.Query,
    ...campaignResolvers.Query,
    rewardsChallengeProgress: (_: unknown, args: { id: string; month: string }, context: GraphQLContext) => {
      const access = requirePermission(context, 'finance', 'read')

      return createRewardsProgress(access.idStore).get(args.id, args.month)
    },
    rewardsXpBalance: (_: unknown, __: unknown, context: GraphQLContext) => {
      const access = requirePermission(context, 'settings', 'read')

      return createRewardsProgress(access.idStore).xpBalance()
    },
    rewardsXpHistory: (_: unknown, args: { limit?: number | null }, context: GraphQLContext) => {
      const access = requirePermission(context, 'settings', 'read')

      return createRewardsProgress(access.idStore).xpHistory(args.limit ?? undefined)
    },
    evaluatePublishedRewardsChallenge: async (_: unknown, args: { id: string; version: number; startAt: Date | string; endAt: Date | string }, context: GraphQLContext) => {
      const access = requirePermission(context, 'finance', 'read')
      const challenges = service(context, 'read')
      const version = await challenges.publishedVersion(args.id, args.version)
      const result = await createSalesChallengeEvaluator(access.idStore).execute({ rule: parseRule(version.rule), startAt: new Date(args.startAt).toISOString(), endAt: new Date(args.endAt).toISOString() })

      return { matched: result.matched, explanation: JSON.stringify(result.explanation) }
    },
    rewardsChallenges: (_: unknown, __: unknown, context: GraphQLContext) => service(context, 'read').list(),
    rewardsChallengeVersions: (_: unknown, args: { id: string }, context: GraphQLContext) => service(context, 'read').versions(args.id),
    simulateRewardsSalesRule: async (_parent: unknown, args: { ruleJson: string; startAt: Date | string; endAt: Date | string }, context: GraphQLContext) => {
      const access = requirePermission(context, 'finance', 'read')
      const rule = parseRule(args.ruleJson)
      const result = await createSalesChallengeEvaluator(access.idStore).execute({ rule, startAt: new Date(args.startAt).toISOString(), endAt: new Date(args.endAt).toISOString() })

      return { matched: result.matched, explanation: JSON.stringify(result.explanation) }
    }
  },
  Mutation: {
    ...coinWalletResolvers.Mutation,
    ...levelResolvers.Mutation,
    ...syncResolvers.Mutation,
    ...programResolvers.Mutation,
    ...campaignResolvers.Mutation,
    reconcileRewardsChallenge: (_: unknown, args: { id: string; month: string }, context: GraphQLContext) => {
      requirePermission(context, 'finance', 'read')
      const actor = authorizedActor(context, 'update')

      return createRewardsProgress(actor.storeId).reconcile(args.id, args.month, actor.id)
    },
    createRewardsChallenge: (_: unknown, args: { name: string; ruleJson: string; idempotencyKey: string; xp?: number | null }, context: GraphQLContext) => authoring(context).create(args.name, parseRule(args.ruleJson), args.idempotencyKey, args.xp ?? undefined),
    updateRewardsChallenge: (_: unknown, args: { id: string; expectedRevision: number; name: string; ruleJson: string; xp?: number | null }, context: GraphQLContext) => authoring(context).update(args.id, args.expectedRevision, args.name, parseRule(args.ruleJson), args.xp ?? undefined),
    publishRewardsChallenge: (_: unknown, args: { id: string; expectedRevision: number; idempotencyKey: string }, context: GraphQLContext) => authoring(context).publish(args.id, args.expectedRevision, args.idempotencyKey)
  }
}
