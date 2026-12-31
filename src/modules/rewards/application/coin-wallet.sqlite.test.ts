/** @jest-environment node */
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { makeExecutableSchema } from '@graphql-tools/schema'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'
import { graphql } from 'graphql'
import { Sequelize } from 'sequelize'

import { createCentralRewardsWallet } from '../infrastructure/central-wallet.factory'
import { createRewardChallenges } from '../infrastructure/challenges.factory'
import { up as migrateChallenges } from '../infrastructure/db/sequelize/migrations/ddl/20261204130000-rewards-challenges'
import { up as migrateProgress } from '../infrastructure/db/sequelize/migrations/ddl/20261204140000-rewards-progress'
import { up as migrateJobs } from '../infrastructure/db/sequelize/migrations/ddl/20261204150000-rewards-reconcile-jobs'
import { up as migrateWallet } from '../infrastructure/db/sequelize/migrations/ddl/20261204160000-rewards-wallet'
import { up as migrateLevels } from '../infrastructure/db/sequelize/migrations/ddl/20261205130000-rewards-level-versions'
import { up as migrateProgram } from '../infrastructure/db/sequelize/migrations/ddl/20261205170000-rewards-program'
import { up as migrateCampaigns } from '../infrastructure/db/sequelize/migrations/ddl/20261205190000-rewards-campaigns'
import { up as migrateEligibility } from '../infrastructure/db/sequelize/migrations/ddl/20261205210000-rewards-eligibility'
import { RewardsReconcileJobs } from '../infrastructure/reconcile-jobs'
import { createRewardsRepository } from '../infrastructure/sqlite-repository'
import { coinWalletResolvers } from '../interfaces/graphql/coin-wallet.resolver'
import { levelResolvers } from '../interfaces/graphql/levels.resolver'

jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: jest.fn() }))
// The test supplies an already authenticated GraphQL context and keeps the wallet storage real.
jest.mock('@shared/infrastructure/authorization/access-resolver', () => ({}))
jest.mock('@modules/auth/infrastructure/services/auth-version.service', () => ({}))
jest.mock('@modules/auth/infrastructure/services/temporary-session.guard', () => ({}))

describe('Rewards SQLite runtime', () => {
  const storeId = 'rewards-runtime-it'

  it('publishes levels centrally and projects the current level from the tenant XP ledger', async () => {
    const env = process.env

    process.env = { ...env, REWARDS_CENTRAL_AUTHORITY: '1', REWARDS_PLATFORM_OPERATOR_IDS: 'operator', POS_ORCHESTRATED: '0' }
    const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    const qi = db.getQueryInterface()
    const other = 'other-store'

    try {
      for (const idStore of [storeId, other]) {
        const tenant = getTenantName(idStore)

        await migrateChallenges(qi, tenant)
        await migrateProgress(qi, tenant)
        await migrateLevels(qi, tenant)
      }
      jest.mocked(connect).mockReturnValue(db)
      const schema = makeExecutableSchema({
        typeDefs: ['type Query { _status: Boolean } type Mutation { _status: Boolean }',
          readFileSync(join(__dirname, '../interfaces/graphql/levels.gql'), 'utf8')],
        resolvers: levelResolvers
      })
      const execute = (source: string, user: string, variables?: Record<string, unknown>, idStore = storeId) => graphql({
        schema, source, variableValues: variables,
        contextValue: {
          User: { id: user }, restaurant: idStore,
          access: { idStore, isOwner: user === 'owner', permissions: { settings: ['read', 'update'] } }
        }
      })
      const levels = [
        { name: 'Oro', minXp: '5000', color: '#aa8844', icon: 'goal' },
        { name: 'Bronce', minXp: '0', color: '#664422', icon: 'badge' },
        { name: 'Plata', minXp: '1000', color: '#aabbcc', icon: 'star' }
      ]
      const input = { levels, version: 0, key: 'levels-request' }
      const publish = `mutation($levels: [RewardsLevelInput!]!, $version: Int!, $key: String!) {
        publishRewardsLevels(levels: $levels, expectedVersion: $version, idempotencyKey: $key)
      }`
      const query = '{ rewardsMerchantLevel { version xp current { name } next { name } remainingXp levels { name } } }'

      expect((await execute(publish, 'owner', input)).errors?.[0]?.extensions.code).toBe('FORBIDDEN')
      const duplicate = [{ ...levels[0] }, { ...levels[1], minXp: levels[0].minXp }]

      expect((await execute(publish, 'operator', { ...input, levels: duplicate })).errors?.[0]?.message).toBe('REWARDS_DUPLICATE_LEVEL')
      expect((await execute(publish, 'operator', input)).data).toEqual({ publishRewardsLevels: 1 })
      expect((await execute(publish, 'operator', { ...input, levels: [...levels].reverse() })).data).toEqual({ publishRewardsLevels: 1 })
      expect((await execute(publish, 'operator', { ...input, key: 'other-key' })).errors?.[0]?.message).toBe('REWARDS_LEVEL_VERSION_CONFLICT')

      await createRewardsRepository(storeId, db).transaction(async tx => {
        await tx.exec(`INSERT INTO ${tx.table('rewards_xp_ledger')} VALUES
          ('xp-1',:store,'challenge','2026-10-01',1,1,1000,'actor','2026-12-01')`, { store: storeId })
      })
      expect((await execute(query, 'owner')).data?.rewardsMerchantLevel).toMatchObject({
        xp: '1000', version: 1, current: { name: 'Plata' }, next: { name: 'Oro' }, remainingXp: '4000',
        levels: [{ name: 'Bronce' }, { name: 'Plata' }, { name: 'Oro' }]
      })
      expect((await execute(query, 'owner', undefined, other)).data?.rewardsMerchantLevel).toMatchObject({
        xp: '0', version: 0, current: null, levels: []
      })
      await createRewardsRepository(storeId, db).transaction(async tx => {
        await tx.exec(`INSERT INTO ${tx.table('rewards_xp_ledger')} VALUES
          ('xp-2',:store,'challenge','2026-10-01',2,1,-1000,'actor','2026-12-02')`, { store: storeId })
      })
      expect((await execute(query, 'owner')).data?.rewardsMerchantLevel).toMatchObject({ xp: '0', current: { name: 'Bronce' }, next: { name: 'Plata' } })
      process.env.POS_ORCHESTRATED = '1'
      expect((await execute(query, 'owner')).errors?.[0]?.extensions.code).toBe('REWARDS_CENTRAL_UNAVAILABLE')
    } finally {
      process.env = env
      jest.mocked(connect).mockReset()
      await db.close()
    }
  })

  it('runs the operator and merchant wallet flow through GraphQL against SQLite', async () => {
    const env = process.env

    process.env = { ...env, REWARDS_CENTRAL_AUTHORITY: '1', REWARDS_PLATFORM_OPERATOR_IDS: 'requester,operator', POS_ORCHESTRATED: '0' }
    const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })

    try {
      await migrateWallet(db.getQueryInterface(), getTenantName(storeId))
      await migrateProgram(db.getQueryInterface(), getTenantName(storeId))
      await migrateEligibility(db.getQueryInterface(), getTenantName(storeId))
      await migrateCampaigns(db.getQueryInterface(), getTenantName(storeId))
      jest.mocked(connect).mockReturnValue(db)
      const schema = makeExecutableSchema({
        typeDefs: ['type Query { _status: Boolean } type Mutation { _status: Boolean }',
          readFileSync(join(__dirname, '../interfaces/graphql/coin-wallet.gql'), 'utf8')],
        resolvers: coinWalletResolvers
      })
      const execute = (source: string, user: string, variables?: Record<string, unknown>) => graphql({
        schema, source, variableValues: variables,
        contextValue: {
          User: { id: user }, restaurant: storeId,
          access: { idStore: storeId, isOwner: user === 'owner', permissions: { settings: ['read', 'update'] } }
        }
      })
      const run = async (source: string, user: string, variables?: Record<string, unknown>) => {
        const response = await execute(source, user, variables)

        expect(response.errors).toBeUndefined()

        return response.data
      }

      await run('mutation { requestRewardsCoinGrant(sourceId:"case-1",amount:50,reason:"Verificado") { sourceId } }', 'requester')
      const approval = 'mutation { approveRewardsCoinGrant(sourceId:"case-1") { approvedBy } }'

      expect((await execute(approval, 'requester')).errors?.[0]?.message).toBe('REWARDS_SELF_APPROVAL')
      expect(await run(approval, 'operator')).toEqual({ approveRewardsCoinGrant: { approvedBy: 'operator' } })
      const catalog = await run('mutation { createRewardsCatalogItem(idempotencyKey:"item-1",name:"Taller",cost:50) { id } }', 'operator')
      const item = catalog?.createRewardsCatalogItem as { id: string }
      const redeem = 'mutation($id: ID!) { redeemRewardsCatalogItem(rewardId:$id,idempotencyKey:"redeem-1") { id status } }'
      const first = await run(redeem, 'owner', { id: item.id })

      expect(await run(redeem, 'owner', { id: item.id })).toEqual(first)
      expect(await run('{ rewardsCoinBalance }', 'owner')).toEqual({ rewardsCoinBalance: 0 })
      const redemption = first?.redeemRewardsCatalogItem as { id: string }

      await run('mutation($id: ID!) { resolveRewardsRedemption(id:$id,outcome:CANCELLED,reference:"delivery-1") { status } }', 'operator', { id: redemption.id })
      expect(await run('{ rewardsCoinBalance }', 'owner')).toEqual({ rewardsCoinBalance: 50 })
      process.env.POS_ORCHESTRATED = '1'
      expect(await run('{ rewardsWalletAccess { available canOperate canRedeem } }', 'operator')).toEqual({
        rewardsWalletAccess: { available: false, canOperate: false, canRedeem: false }
      })
    } finally {
      process.env = env
      jest.mocked(connect).mockReset()
      await db.close()
    }
  })

  it('uses the real wallet and job storage adapters on a disposable SQLite file', async () => {
    const env = process.env

    process.env = { ...env, REWARDS_CENTRAL_AUTHORITY: '1', POS_ORCHESTRATED: '0' }
    const dir = await mkdtemp(join(tmpdir(), 'rewards-runtime-'))
    const options = { dialect: 'sqlite', storage: join(dir, 'rewards.sqlite'), logging: false } as const
    const firstDb = new Sequelize(options)
    const secondDb = new Sequelize(options)

    try {
      const qi = firstDb.getQueryInterface()
      const tenant = getTenantName(storeId)

      await migrateChallenges(qi, tenant)
      await migrateProgress(qi, tenant)
      await migrateJobs(qi, tenant)
      await migrateWallet(qi, tenant)
      await migrateProgram(qi, tenant)
      await migrateEligibility(qi, tenant)
      await migrateCampaigns(qi, tenant)

      jest.mocked(connect).mockReturnValue(firstDb)
      const first = createCentralRewardsWallet(storeId)
      const challenges = createRewardChallenges(storeId, 'operator')

      jest.mocked(connect).mockReturnValue(secondDb)
      const second = createCentralRewardsWallet(storeId)
      const item = await first.createCatalogItem('operator', 'reward-item-1', 'Premio', 100)

      await first.requestGrant('requester', 'reviewed-source', 100, 'Entrega revisada')
      await Promise.all([first.approveGrant('operator', 'reviewed-source'), second.approveGrant('operator', 'reviewed-source')])

      const requests = await Promise.allSettled([
        first.redeem('owner', item.id, 'redemption-1'),
        second.redeem('owner', item.id, 'redemption-2')
      ])

      expect(requests.filter(result => result.status === 'fulfilled')).toHaveLength(1)
      expect(requests.find(result => result.status === 'rejected')).toMatchObject({ reason: { message: 'REWARDS_INSUFFICIENT_COINS' } })
      expect(await first.balance()).toBe(0)
      expect(await second.redemptions()).toHaveLength(1)
      const [redemption] = await second.redemptions()

      await first.resolve('operator', redemption.id, 'CANCELLED', 'reference')
      expect(await second.balance()).toBe(100)

      const draft = await challenges.create('Reto', {
        metric: 'sales.effective.count', op: 'gte', value: '1', unit: 'count',
        window: { kind: 'calendar_month', timeZone: 'America/Bogota' }
      }, 'challenge-key')
      const publication = await challenges.publish(draft.id, draft.revision, 'publication-key')
      const nextYear = new Date(Date.UTC(new Date(publication.publishedAt).getUTCFullYear() + 1, 1, 1, 6))
      const jobs = new RewardsReconcileJobs(createRewardsRepository(storeId, secondDb))

      await jobs.schedule('', nextYear)
      const lease = await jobs.claim(nextYear)

      expect(lease?.challengeId).toBe(draft.id)
      expect(await jobs.claim(nextYear)).toBeNull()
    } finally {
      process.env = env
      jest.mocked(connect).mockReset()
      await Promise.all([firstDb.close(), secondDb.close()])
      await rm(dir, { recursive: true, force: true })
    }
  })
})
