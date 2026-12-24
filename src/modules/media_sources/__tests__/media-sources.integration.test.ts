/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-media-a'
const OTHER = 'store-media-b'
const sandbox = createTenantSandbox(STORE, { id: 'owner-media' })

jest.setTimeout(120_000)

const load = () => ({
  migration: require('../infrastructure/db/sequelize/migrations/ddl/20261224100000-media-source-connections'),
  Repository: require('../infrastructure/db/sequelize/sequelize-media-connection.repository').SequelizeMediaConnectionRepository,
  fakes: require('./support/fakes') as typeof import('./support/fakes'),
  tenantOf: require('@shared/utils/tenant.utils').getTenantName as (store: string) => string
})

describe('Conexiones de galerías — SQLite real', () => {
  let ctx: ReturnType<typeof load>
  const repo = (store: string) => new ctx.Repository(ctx.tenantOf(store), store)
  const service = (store: string) => ctx.fakes.buildService({ storeId: store, repository: repo(store) })

  beforeAll(async () => {
    await sandbox.setup(async db => {
      ctx = load()
      const queryInterface = db.connect().getQueryInterface()

      for (const store of [STORE, OTHER]) {
        // Dos veces: la migración es idempotente.
        await ctx.migration.up(queryInterface, ctx.tenantOf(store))
        await ctx.migration.up(queryInterface, ctx.tenantOf(store))
      }
    })
  })
  afterAll(async () => { await sandbox.teardown() })

  it('cada comercio ve solo su conexión y sobrevive a un reinicio', async () => {
    await service(STORE).service.completeAuthorization('owner-media', 'tx', 'a')
    // Servicio nuevo sin memoria compartida = proceso reiniciado.
    expect(await service(STORE).service.connection()).toMatchObject({ state: 'CONNECTED', username: 'mi.tienda' })
    expect(await service(OTHER).service.connection()).toMatchObject({ state: 'DISCONNECTED', username: null })
    expect(await ctx.fakes.codeOf(service(OTHER).service.page(null))).toBe('NOT_CONNECTED')
  })

  it('el token queda cifrado en la base', async () => {
    const row = await sandbox.db.models.MediaSourceConnection.schema(ctx.tenantOf(STORE)).findOne({ attributes: ['tokenCipher'], raw: true })

    expect(JSON.stringify(row)).not.toContain('token-1')
  })

  it('reconectar reemplaza la fila y una escritura de la conexión anterior no la toca', async () => {
    const before = await repo(STORE).find('INSTAGRAM')

    await service(STORE).service.completeAuthorization('owner-media', 'tx2', 'a')
    expect(await repo(STORE).update(before.connectionId, { revoked: true })).toBe(false)
    expect(await sandbox.db.models.MediaSourceConnection.schema(ctx.tenantOf(STORE)).count()).toBe(1)
    expect((await service(STORE).service.connection()).state).toBe('CONNECTED')
  })

  it('desconectar borra token y datos solo del comercio que lo pide', async () => {
    await service(OTHER).service.completeAuthorization('owner-media', 'tx3', 'a')
    await service(STORE).service.disconnect()
    expect(await repo(STORE).find('INSTAGRAM')).toBeNull()
    expect((await service(OTHER).service.connection()).state).toBe('CONNECTED')
  })
})
