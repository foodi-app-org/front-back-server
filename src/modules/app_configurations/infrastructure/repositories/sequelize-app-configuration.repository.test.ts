import { assertValidConfigurationValue } from '../../domain/configuration-schema'
import { ConfigurationScope } from '../../domain/entities/app-configuration.entity'

const transaction = jest.fn()
const record = { id: 'cfg-1', get: () => 'RETAIL_IVA', update: jest.fn(), destroy: jest.fn(), version: 1, description: null, toJSON: () => ({}) }
const configurationModel = {
  sequelize: { transaction },
  findOne: jest.fn(async (): Promise<unknown> => record),
  findAll: jest.fn(async (): Promise<unknown[]> => []),
  create: jest.fn()
}
const eventModel = { create: jest.fn() }

jest.mock('../../../../shared/infrastructure/db/sequelize/orm/models', () => ({
  models: {
    AppConfiguration: { schema: () => configurationModel },
    ConfigurationEvent: { schema: () => eventModel }
  }
}))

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

describe('moneda guardada antes de quedar solo COP', () => {
  const row = (componentName: string, key: string, value: unknown) => ({ scope: ConfigurationScope.STORE, componentName, key, value, version: 1 })
  const identity = { scope: ConfigurationScope.STORE, ownerId: 'store-1', componentName: 'StoreSettings', key: 'currency' }
  const repository = new SequelizeAppConfigurationRepository()

  it('find, findAll y resolve la leen como COP; las demás llaves no cambian', async () => {
    configurationModel.findOne.mockResolvedValue(row('StoreSettings', 'currency', '"USD"'))
    expect((await repository.find(identity))?.value).toBe('COP')
    expect((await repository.resolve({ componentName: 'StoreSettings', key: 'currency', context: { storeId: 'store-1', userId: 'u' } }))?.value).toBe('COP')
    configurationModel.findAll.mockResolvedValue([row('StoreSettings', 'currency', '"EUR"'), row('StoreSettings', 'numberFormat', '"en-US"'), row('Otro', 'currency', '"USD"')])
    expect((await repository.findAll({ scope: ConfigurationScope.STORE, ownerId: 'store-1' })).map(item => item.value)).toEqual(['COP', 'en-US', 'USD'])
  })

  it('escribir otra moneda se rechaza', () => {
    expect(() => assertValidConfigurationValue({ ...identity, value: 'COP' })).not.toThrow()
    for (const value of ['USD', 'EUR', 'cop']) expect(() => assertValidConfigurationValue({ ...identity, value })).toThrow('no es una opción válida')
  })
})
