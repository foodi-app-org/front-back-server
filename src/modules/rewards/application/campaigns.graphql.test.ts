import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { makeExecutableSchema } from '@graphql-tools/schema'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'
import { graphql } from 'graphql'
import { Sequelize } from 'sequelize'

import { up as migrateChallenges } from '../infrastructure/db/sequelize/migrations/ddl/20261204130000-rewards-challenges'
import { up as migrateProgress } from '../infrastructure/db/sequelize/migrations/ddl/20261204140000-rewards-progress'
import { up as migrateWallet } from '../infrastructure/db/sequelize/migrations/ddl/20261204160000-rewards-wallet'
import { up as migrateProgram } from '../infrastructure/db/sequelize/migrations/ddl/20261205170000-rewards-program'
import { up as migrateCampaigns } from '../infrastructure/db/sequelize/migrations/ddl/20261205190000-rewards-campaigns'
import { up as migrateEligibility } from '../infrastructure/db/sequelize/migrations/ddl/20261205210000-rewards-eligibility'
import { campaignResolvers } from '../interfaces/graphql/campaigns.resolver'

jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: jest.fn() }))
jest.mock('@shared/infrastructure/authorization/access-resolver', () => ({}))
jest.mock('@modules/auth/infrastructure/services/auth-version.service', () => ({}))
jest.mock('@modules/auth/infrastructure/services/temporary-session.guard', () => ({}))

/** Campaign, budget and delivery operations: platform operators only, four eyes, central authority only. */
describe('Rewards campaigns GraphQL authorization', () => {
  const store = 'store-campaigns-gql'
  const env = process.env
  let db: Sequelize
  const schema = makeExecutableSchema({
    typeDefs: ['type Query { _status: Boolean } type Mutation { _status: Boolean }',
      readFileSync(join(__dirname, '../interfaces/graphql/coin-wallet.gql'), 'utf8'),
      readFileSync(join(__dirname, '../interfaces/graphql/campaigns.gql'), 'utf8')],
    resolvers: { Query: { ...campaignResolvers.Query }, Mutation: { ...campaignResolvers.Mutation } },
    resolverValidationOptions: { requireResolversToMatchSchema: 'ignore' }
  })
  const execute = (source: string, user: string, variables?: Record<string, unknown>) => graphql({
    schema, source, variableValues: variables,
    contextValue: { User: { id: user }, restaurant: store, access: { idStore: store, isOwner: user === 'owner', permissions: { settings: ['read', 'update'] } } }
  })
  const OPS = '{ rewardsCampaignOperations { deliveryProvider budgets { id } campaigns { id status } } }'
  const BUDGET = 'mutation { createRewardsBudget(idempotencyKey: "b-1", name: "Q4", capCoins: 1000, period: TOTAL) { id } }'

  beforeEach(async () => {
    process.env = { ...env, REWARDS_CENTRAL_AUTHORITY: '1', REWARDS_PLATFORM_OPERATOR_IDS: 'op-1,op-2', POS_ORCHESTRATED: '0', REWARDS_DELIVERY_URL: '' }
    db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    const qi = db.getQueryInterface()
    const tenant = getTenantName(store)

    for (const up of [migrateChallenges, migrateProgress, migrateWallet, migrateProgram, migrateEligibility, migrateCampaigns]) await up(qi, tenant)
    jest.mocked(connect).mockReturnValue(db)
  })
  afterEach(async () => { process.env = env; await db.close() })

  it('rejects the store owner and any non-operator, for queries and mutations', async () => {
    for (const user of ['owner', 'employee']) {
      expect((await execute(OPS, user)).errors?.[0]?.extensions.code).toBe('FORBIDDEN')
      expect((await execute(BUDGET, user)).errors?.[0]?.extensions.code).toBe('FORBIDDEN')
    }
    expect((await execute(BUDGET, 'owner')).data).toBeNull()
  })

  it('lets operators manage budgets, validates triggers and refuses external items without a provider', async () => {
    const budget = (await execute(BUDGET, 'op-1')).data?.createRewardsBudget as { id: string }

    expect(budget.id).toBeTruthy()
    const create = await execute('mutation($input: RewardsCampaignInput!) { createRewardsCampaign(idempotencyKey: "c-1", input: $input) { id status } }', 'op-1', {
      input: { name: 'Bono', triggerKind: 'LEVEL_REACHED', triggerRef: 'iron', coins: 10, budgetId: budget.id, startsAt: '2026-12-01T05:00:00.000Z', endsAt: null }
    })

    // The level trigger needs a published program: without one the trigger is unknown (no blind campaigns).
    expect(create.errors?.[0]?.message).toContain('REWARDS_CAMPAIGN_TRIGGER_UNKNOWN')
    const external = await execute('mutation { createRewardsExternalCatalogItem(idempotencyKey: "x", name: "Bono", cost: 10, providerSku: "SKU") { id } }', 'op-1')

    expect(external.errors?.[0]?.extensions.code).toBe('FAILED_PRECONDITION')
    expect((await execute(OPS, 'op-2')).data?.rewardsCampaignOperations).toMatchObject({ deliveryProvider: null, budgets: [{ id: budget.id }], campaigns: [] })
  })

  it('is unavailable outside the central authority', async () => {
    process.env.REWARDS_CENTRAL_AUTHORITY = '0'
    expect((await execute(OPS, 'op-1')).errors).toHaveLength(1)
    expect((await execute(BUDGET, 'op-1')).data).toBeNull()
  })
})
