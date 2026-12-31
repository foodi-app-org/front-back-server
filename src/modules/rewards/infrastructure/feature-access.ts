import type { FeatureAccessChecker } from '@shared/infrastructure/authorization/feature-gates'

import { USABLE_ELIGIBILITY } from '../domain/eligibility'
import { createRewardsProgramService } from './program.factory'

const MISSING_SCHEMA = /no such table/i

/**
 * Backend decision for gated operations. An unmanaged feature or a tenant whose Rewards schema
 * is not migrated yet stays open: gamification must not block an operation it cannot evaluate.
 * Any other failure is raised (fail closed) so a broken read never unlocks a feature silently.
 */
export const rewardsFeatureAccessChecker: FeatureAccessChecker = async (storeId, featureKey) => {
  const service = createRewardsProgramService(storeId)

  try {
    const access = await service.read(tx => service.featureAccess(tx, featureKey))

    if (access.state === 'NOT_GATED' || USABLE_ELIGIBILITY.has(access.state)) return { allowed: true }
    const feature = access.feature

    return {
      allowed: false,
      state: access.state,
      title: feature?.lockedTitle,
      description: access.state === 'REVOKED'
        ? 'Esta funcionalidad fue suspendida para tu comercio. Contacta a soporte.'
        : access.state === 'RESTRICTED'
          ? 'Este beneficio está en pausa porque tus ventas efectivas cambiaron. Se reactiva solo con tu próxima venta; tus datos y tu equipo se conservan.'
          : feature?.lockedDescription,
      requirement: feature?.unlockedBy,
      actionHref: feature?.actionHref
    }
  } catch (error) {
    if (error instanceof Error && MISSING_SCHEMA.test(error.message)) return { allowed: true }
    throw error
  }
}
