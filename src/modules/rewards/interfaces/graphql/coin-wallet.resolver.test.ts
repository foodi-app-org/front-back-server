import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'

import {
 createCentralRewardsWallet, isRewardPlatformOperator, rewardsCentralEnabled
} from '../../infrastructure/central-wallet.factory'
import { coinWalletResolvers } from './coin-wallet.resolver'

jest.mock('@shared/infrastructure/authorization/authorize', () => ({ requirePermission: jest.fn() }))
jest.mock('@modules/cash_management/infrastructure/validators/cash-access', () => ({ sessionActor: jest.fn() }))
jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: jest.fn() }))

describe('central rewards authorization', () => {
  const env = process.env

  beforeEach(() => {
    process.env = { ...env, REWARDS_CENTRAL_AUTHORITY: '1', REWARDS_PLATFORM_OPERATOR_IDS: 'reviewer', POS_ORCHESTRATED: '0' }
    jest.clearAllMocks()
  })
  afterEach(() => { process.env = env })
  const context = {} as never

  it('enables the central wallet exclusively on explicitly configured SQLite instances', () => {
    expect(rewardsCentralEnabled({}, 'sqlite')).toBe(false)
    expect(rewardsCentralEnabled({ REWARDS_CENTRAL_AUTHORITY: '1', POS_ORCHESTRATED: '1' }, 'sqlite')).toBe(false)
    expect(rewardsCentralEnabled(process.env, 'sqlite')).toBe(true)
    expect(rewardsCentralEnabled(process.env, 'other')).toBe(false)
    expect(isRewardPlatformOperator('reviewer')).toBe(true)
    expect(isRewardPlatformOperator('owner')).toBe(false)
    jest.mocked(connect).mockReturnValue({ getDialect: () => 'other' } as never)
    expect(() => createCentralRewardsWallet('store-a')).toThrow('REWARDS_CENTRAL_UNAVAILABLE')
  })

  it('rejects a merchant owner making or approving their own grants without platform authorization', () => {
    jest.mocked(requirePermission).mockReturnValue({ idStore: 'store-a', isOwner: true } as never)
    jest.mocked(sessionActor).mockReturnValue({ id: 'owner', storeId: 'store-a' } as never)
    expect(() => coinWalletResolvers.Mutation.requestRewardsCoinGrant(null, { sourceId: 'r1', amount: 200, reason: 'example' }, context)).toThrow('No tienes permiso')
    expect(() => coinWalletResolvers.Mutation.approveRewardsCoinGrant(null, { sourceId: 'r1' }, context)).toThrow('No tienes permiso')
    expect(connect).not.toHaveBeenCalled()
  })

  it('rejects cross-tenant and non-owner redemption before opening a wallet', () => {
    jest.mocked(requirePermission).mockReturnValue({ idStore: 'store-a', isOwner: true } as never)
    jest.mocked(sessionActor).mockReturnValue({ id: 'owner', storeId: 'store-b' } as never)
    const redeem = () => coinWalletResolvers.Mutation.redeemRewardsCatalogItem(null, { rewardId: 'id', idempotencyKey: 'x' }, context)

    expect(redeem).toThrow('No tienes permiso')
    jest.mocked(requirePermission).mockReturnValue({ idStore: 'store-a', isOwner: false } as never)
    jest.mocked(sessionActor).mockReturnValue({ id: 'member', storeId: 'store-a' } as never)
    expect(redeem).toThrow('No tienes permiso')
    expect(connect).not.toHaveBeenCalled()
  })

  it('reports the wallet capabilities for the authorized tenant without granting write access', () => {
    jest.mocked(connect).mockReturnValue({ getDialect: () => 'sqlite' } as never)
    const access = (isOwner: boolean, permissions: string[]) =>
      jest.mocked(requirePermission).mockReturnValue({ idStore: 'store-a', isOwner, permissions: { settings: permissions } } as never)
    const read = () => coinWalletResolvers.Query.rewardsWalletAccess(null, null, context)

    access(false, ['read', 'update'])
    jest.mocked(sessionActor).mockReturnValue({ id: 'reviewer', storeId: 'store-a' } as never)
    expect(read()).toEqual({ actorId: 'reviewer', available: true, canOperate: true, isPlatformOperator: true, canRedeem: false })
    access(false, ['read'])
    expect(read()).toMatchObject({ available: true, canOperate: false, isPlatformOperator: false, canRedeem: false })
    access(true, ['read', 'update'])
    jest.mocked(sessionActor).mockReturnValue({ id: 'owner', storeId: 'store-a' } as never)
    expect(read()).toMatchObject({ available: true, canOperate: false, isPlatformOperator: false, canRedeem: true })
    jest.mocked(sessionActor).mockReturnValue({ id: 'reviewer', storeId: 'store-b' } as never)
    expect(read()).toMatchObject({ available: true, canOperate: false, isPlatformOperator: false, canRedeem: false })
    access(false, ['read', 'update'])
    jest.mocked(sessionActor).mockReturnValue({ id: 'reviewer', storeId: 'store-a' } as never)
    process.env.POS_ORCHESTRATED = '1'
    // Local installation: no wallet operations, but the operator may still author challenges.
    expect(read()).toMatchObject({ available: false, canOperate: false, isPlatformOperator: true, canRedeem: false })
  })
})
