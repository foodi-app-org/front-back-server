import { ConfigurationScope } from '../../domain/entities/app-configuration.entity'

const transaction = jest.fn()
const record = { id: 'cfg-1', get: () => 'RETAIL_IVA', update: jest.fn(), destroy: jest.fn(), version: 1, description: null, toJSON: () => ({}) }
const configurationModel = {
  sequelize: { transaction },
  findOne: jest.fn(async () => record),
  create: jest.fn()
}
const eventModel = { create: jest.fn() }

jest.mock('../../../../shared/infrastructure/db/sequelize/orm/models', () => ({
  models: {
    AppConfiguration: { schema: () => configurationModel },
    ConfigurationEvent: { schema: () => eventModel }
  }
}))

// eslint-disable-next-line import/first
import { SequelizeAppConfigurationRepository } from './sequelize-app-configuration.repository'

describe('SequelizeAppConfigurationRepository: transacciones gestionadas', () => {
  beforeEach(() => {
    transaction.mockReset()
    // Transacción gestionada: Sequelize la encola en SQLite (un escritor) y hace commit/rollback.
    transaction.mockImplementation(async (work?: (t: unknown) => Promise<unknown>) => {
      if (typeof work !== 'function') throw new Error('transacción no gestionada: corre en paralelo y falla con SQLITE_BUSY')
      return work({ LOCK: { UPDATE: 'UPDATE' } })
    })
  })

  const input = {
    scope: ConfigurationScope.STORE,
    ownerId: 'store-1',
    componentName: 'StoreSettings',
    key: 'taxActivity',
    value: 'RESTAURANT_INC',
    actorId: 'user-1'
  }

  it('upsert, upsertMany y reset usan transacciones gestionadas (encolables)', async () => {
    const repository = new SequelizeAppConfigurationRepository()
    await expect(repository.upsert(input)).resolves.toBeDefined()
    await expect(repository.upsertMany([input, { ...input, key: 'taxDefaultCode', value: 'INC_8' }])).resolves.toHaveLength(2)
    await expect(repository.reset({ scope: input.scope, ownerId: input.ownerId, componentName: input.componentName, key: input.key })).resolves.toBe(true)
    expect(transaction).toHaveBeenCalledTimes(3)
    for (const [work] of transaction.mock.calls) expect(typeof work).toBe('function')
  })

  it('propaga el error de la transacción como Error', async () => {
    transaction.mockImplementationOnce(async () => { throw 'SQLITE_BUSY' })
    await expect(new SequelizeAppConfigurationRepository().upsert(input)).rejects.toThrow('SQLITE_BUSY')
  })
})
