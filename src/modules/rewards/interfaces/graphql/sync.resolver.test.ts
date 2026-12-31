/** @jest-environment node */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { makeExecutableSchema } from '@graphql-tools/schema'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'
import { graphql } from 'graphql'
import { Sequelize } from 'sequelize'

import { up as migrateSync } from '../../infrastructure/db/sequelize/migrations/ddl/20261205150000-rewards-sync'
import { syncResolvers } from './sync.resolver'

jest.mock('@shared/infrastructure/db/sequelize/sequelize.connect', () => ({ __esModule: true, default: jest.fn() }))
jest.mock('@shared/infrastructure/authorization/access-resolver', () => ({}))
jest.mock('@modules/auth/infrastructure/services/auth-version.service', () => ({}))
jest.mock('@modules/auth/infrastructure/services/temporary-session.guard', () => ({}))

describe('Rewards installation provisioning GraphQL', () => {
  const env = process.env
  let db: Sequelize
  const schema = makeExecutableSchema({
    typeDefs: ['type Query { _status: Boolean } type Mutation { _status: Boolean }', readFileSync(join(__dirname, 'sync.gql'), 'utf8')],
    resolvers: syncResolvers
  })
  const execute = (source: string, user: string, idStore = 'store-a', permissions = ['read', 'update'], variables?: Record<string, unknown>) => graphql({
    schema, source, variableValues: variables,
    contextValue: { User: { id: user }, restaurant: idStore, access: { idStore, isOwner: user === 'owner', permissions: { settings: permissions } } }
  })
  const register = 'mutation { registerRewardsSyncInstallation(label: "Caja 1") { installationId token } }'
  const list = '{ rewardsSyncInstallations { installationId label status watermark } }'

  beforeEach(async () => {
    process.env = { ...env, REWARDS_CENTRAL_AUTHORITY: '1', REWARDS_PLATFORM_OPERATOR_IDS: 'operator', POS_ORCHESTRATED: '0' }
    db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    for (const store of ['store-a', 'store-b']) await migrateSync(db.getQueryInterface(), getTenantName(store))
    jest.mocked(connect).mockReturnValue(db)
  })
  afterEach(async () => { process.env = env; await db.close() })

  it('issues a credential only to a platform operator of the active store and never lists the token', async () => {
    expect((await execute(register, 'owner')).errors?.[0]?.extensions.code).toBe('FORBIDDEN')
    expect((await execute(register, 'operator', 'store-a', ['read'])).errors?.[0]).toBeDefined()
    const issued = (await execute(register, 'operator')).data?.registerRewardsSyncInstallation as { installationId: string; token: string }

    expect(issued.token.length).toBeGreaterThanOrEqual(43)
    const rows = (await execute(list, 'operator')).data?.rewardsSyncInstallations as Array<Record<string, unknown>>

    expect(rows).toEqual([{ installationId: issued.installationId, label: 'Caja 1', status: 'ACTIVE', watermark: null }])
    expect(JSON.stringify(rows)).not.toContain(issued.token)
    expect((await execute(list, 'operator', 'store-b')).data?.rewardsSyncInstallations).toEqual([])
    const revoke = 'mutation($id: ID!) { revokeRewardsSyncInstallation(installationId: $id) }'

    expect((await execute(revoke, 'operator', 'store-b', ['read', 'update'], { id: issued.installationId })).errors?.[0]?.message).toBe('REWARDS_SYNC_INSTALLATION_NOT_FOUND')
    expect((await execute(revoke, 'operator', 'store-a', ['read', 'update'], { id: issued.installationId })).data).toEqual({ revokeRewardsSyncInstallation: true })
  })

  it('is unavailable outside the central authority', async () => {
    process.env.POS_ORCHESTRATED = '1'
    expect((await execute(register, 'operator')).errors?.[0]?.extensions.code).toBe('REWARDS_CENTRAL_UNAVAILABLE')
  })
})
