import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'

import { createRewardChallenges } from '../../infrastructure/challenges.factory'
import { createRewardsProgress } from '../../infrastructure/progress.factory'
import { createSalesChallengeEvaluator } from '../../infrastructure/sales-challenge.factory'
import { rewardsResolvers } from './rewards.resolver'

jest.mock('@shared/infrastructure/authorization/authorize', () => ({ requirePermission: jest.fn() }))
jest.mock('@modules/cash_management/infrastructure/validators/cash-access', () => ({ sessionActor: jest.fn() }))
jest.mock('../../infrastructure/progress.factory', () => ({ createRewardsProgress: jest.fn() }))
jest.mock('../../infrastructure/challenges.factory', () => ({ createRewardChallenges: jest.fn() }))
jest.mock('../../infrastructure/sales-challenge.factory', () => ({ createSalesChallengeEvaluator: jest.fn() }))
jest.mock('../../infrastructure/central-wallet.factory', () => ({ isRewardPlatformOperator: (id: string) => id === 'platform-operator', isCentralRewardsAvailable: () => true, createCentralRewardsWallet: jest.fn() }))

describe('rewards simulation resolver', () => {
  const context = {} as never
  const args = { ruleJson: '{}', startAt: '2026-12-01T05:00:00.000Z', endAt: '2027-01-01T05:00:00.000Z' }

  beforeEach(() => jest.clearAllMocks())
  it('requires finance permission and derives the tenant from authorized access', async () => {
    jest.mocked(requirePermission).mockReturnValue({ idStore: 'tenant-a' } as never)
    const execute = jest.fn().mockResolvedValue({ matched: true, explanation: { kind: 'all', matched: true, children: [] } })

    jest.mocked(createSalesChallengeEvaluator).mockReturnValue({ execute } as never)
    const result = await rewardsResolvers.Query.simulateRewardsSalesRule(null, args, context)

    expect(requirePermission).toHaveBeenCalledWith(context, 'finance', 'read')
    expect(createSalesChallengeEvaluator).toHaveBeenCalledWith('tenant-a')
    expect(result.matched).toBe(true)
  })
  it('does not create the evaluator when access is denied', async () => {
    jest.mocked(requirePermission).mockImplementation(() => { throw new Error('FORBIDDEN') })
    await expect(rewardsResolvers.Query.simulateRewardsSalesRule(null, args, context)).rejects.toThrow('FORBIDDEN')
    expect(createSalesChallengeEvaluator).not.toHaveBeenCalled()
  })
  it('rejects malformed rule JSON before using the evaluator', async () => {
    jest.mocked(requirePermission).mockReturnValue({ idStore: 'tenant-a' } as never)
    await expect(rewardsResolvers.Query.simulateRewardsSalesRule(null, { ...args, ruleJson: '{' }, context)).rejects.toThrow('JSON de regla inválido')
    expect(createSalesChallengeEvaluator).not.toHaveBeenCalled()
  })
})

describe('challenge administration authorization', () => {
  it('rejects the merchant owner: a store never defines the XP that raises its own level', async () => {
    jest.mocked(createRewardChallenges).mockClear()
    jest.mocked(requirePermission).mockReturnValue({ idStore: 'tenant-a', isOwner: true } as never)
    jest.mocked(sessionActor).mockReturnValue({ storeId: 'tenant-a', id: 'owner' } as never)
    const args = { id: 'c', expectedRevision: 1, name: 'Reto', ruleJson: '{}', idempotencyKey: 'a', xp: 5000 }

    for (const op of ['createRewardsChallenge', 'updateRewardsChallenge', 'publishRewardsChallenge'] as const) {
      await expect(Promise.resolve().then(() => (rewardsResolvers.Mutation[op] as (...a: unknown[]) => unknown)(null, args, {} as never))).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
    }
    expect(createRewardChallenges).not.toHaveBeenCalled()
  })
  it('lets a platform operator author challenges for the active store only', async () => {
    jest.mocked(requirePermission).mockReturnValue({ idStore: 'tenant-a', isOwner: false } as never)
    jest.mocked(sessionActor).mockReturnValue({ storeId: 'tenant-a', id: 'platform-operator' } as never)
    const create = jest.fn().mockResolvedValue({ id: 'c' })

    jest.mocked(createRewardChallenges).mockReturnValue({ create } as never)
    await rewardsResolvers.Mutation.createRewardsChallenge(null, { name: 'Reto', ruleJson: '{}', idempotencyKey: 'a', xp: 100 }, {} as never)
    expect(createRewardChallenges).toHaveBeenCalledWith('tenant-a', 'platform-operator')
    jest.mocked(sessionActor).mockReturnValue({ storeId: 'tenant-b', id: 'platform-operator' } as never)
    await expect(Promise.resolve().then(() => rewardsResolvers.Mutation.createRewardsChallenge(null, { name: 'Reto', ruleJson: '{}', idempotencyKey: 'b' }, {} as never))).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
  })
  it('requires settings read to list', async () => {
    jest.mocked(requirePermission).mockImplementation(() => { throw new Error('FORBIDDEN') })
    await expect(Promise.resolve().then(() => rewardsResolvers.Query.rewardsChallenges(null, null, {} as never))).rejects.toThrow('FORBIDDEN')
    expect(requirePermission).toHaveBeenLastCalledWith({}, 'settings', 'read')
  })
})

describe('published challenge evaluation', () => {
  beforeEach(() => jest.clearAllMocks())
  it('loads the published rule from the authorized tenant rather than accepting one from the client', async () => {
    jest.mocked(requirePermission).mockReturnValue({ idStore: 'tenant-a' } as never)
    jest.mocked(sessionActor).mockReturnValue({ storeId: 'tenant-a', id: 'operator' } as never)
    const publishedVersion = jest.fn().mockResolvedValue({ rule: '{"all":[]}' })

    jest.mocked(createRewardChallenges).mockReturnValue({ publishedVersion } as never)
    const execute = jest.fn().mockResolvedValue({ matched: false, explanation: { kind: 'all', matched: false, children: [] } })

    jest.mocked(createSalesChallengeEvaluator).mockReturnValue({ execute } as never)
    await rewardsResolvers.Query.evaluatePublishedRewardsChallenge(null, { id: 'challenge', version: 1, startAt: '2026-12-01T05:00:00Z', endAt: '2027-01-01T05:00:00Z' }, {} as never)
    expect(publishedVersion).toHaveBeenCalledWith('challenge', 1)
    expect(createSalesChallengeEvaluator).toHaveBeenCalledWith('tenant-a')
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ rule: { all: [] } }))
  })
  it('rejects mismatched tenant context', async () => {
    jest.mocked(requirePermission).mockReturnValue({ idStore: 'tenant-a' } as never)
    jest.mocked(sessionActor).mockReturnValue({ storeId: 'tenant-b', id: 'operator' } as never)
    await expect(rewardsResolvers.Query.evaluatePublishedRewardsChallenge(null, { id: 'x', version: 1, startAt: '', endAt: '' }, {} as never)).rejects.toThrow('Comercio inválido')
    expect(createRewardChallenges).not.toHaveBeenCalled()
  })
})

describe('challenge progress', () => {
  beforeEach(() => jest.clearAllMocks())
  it('uses the owner and tenant authorized to reconcile, and checks access to sales facts', async () => {
    const context = {} as never

    jest.mocked(requirePermission).mockReturnValue({ idStore: 'tenant-a', isOwner: true } as never)
    jest.mocked(sessionActor).mockReturnValue({ id: 'owner-a', storeId: 'tenant-a' } as never)
    const reconcile = jest.fn().mockResolvedValue({ matched: true, xp: 500 })

    jest.mocked(createRewardsProgress).mockReturnValue({ reconcile } as never)
    const result = await rewardsResolvers.Mutation.reconcileRewardsChallenge(null, { id: 'a', month: '2026-12' }, context)

    expect(result.xp).toBe(500)
    expect(requirePermission).toHaveBeenCalledWith(context, 'finance', 'read')
    expect(requirePermission).toHaveBeenCalledWith(context, 'settings', 'update')
    expect(createRewardsProgress).toHaveBeenCalledWith('tenant-a')
    expect(reconcile).toHaveBeenCalledWith('a', '2026-12', 'owner-a')
  })
  it('rejects mismatched membership before opening the write service', () => {
    jest.mocked(requirePermission).mockReturnValue({ idStore: 'tenant-a', isOwner: true } as never)
    jest.mocked(sessionActor).mockReturnValue({ id: 'owner-b', storeId: 'tenant-b' } as never)
    expect(() => rewardsResolvers.Mutation.reconcileRewardsChallenge(null, { id: 'a', month: '2026-12' }, {} as never))
      .toThrow('Comercio inválido')
    expect(createRewardsProgress).not.toHaveBeenCalled()
  })
})
