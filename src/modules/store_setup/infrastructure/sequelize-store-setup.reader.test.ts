import { Op } from 'sequelize'

const count = { schedule: jest.fn(), category: jest.fn(), product: jest.fn(), table: jest.fn() }
const usedCategories = jest.fn()
const getAll = jest.fn()

jest.mock('@shared/infrastructure/db/sequelize/orm/models', () => {
  const model = (fn: jest.Mock) => ({ schema: () => ({ count: fn }) })

  return {
    models: {
      Store: { schema: () => ({ findOne: jest.fn().mockResolvedValue(null) }) },
      ScheduleStore: model(count.schedule),
      CategoryProduct: model(count.category),
      Product: { schema: () => ({ count: count.product, findAll: usedCategories }) },
      Table: model(count.table)
    }
  }
})
jest.mock('@modules/app_configurations/main/factories/app-configuration-services.factory', () => ({
  AppConfigurationServices: { getAll: { execute: (...args: unknown[]) => getAll(...args) } }
}))

jest.mock('./fiscal-setup.reader', () => ({ readFiscalSetup: async () => ({ taxDefined: false, buyerDocumentDeclared: false, hasSales: true }) }))

import { SequelizeStoreSetupReader } from './sequelize-store-setup.reader'

const whereOf = (fn: jest.Mock) => (fn.mock.calls[0][0] as { where: Record<string | symbol, unknown> }).where

describe('SequelizeStoreSetupReader', () => {
  beforeEach(() => {
    Object.values(count).forEach(fn => fn.mockReset().mockResolvedValue(0))
    getAll.mockReset().mockResolvedValue([])
    usedCategories.mockReset().mockResolvedValue([])
  })

  const BY_USER = { id: { [Op.ne]: null, [Op.notIn]: [''] } }

  it('counts every active schedule and, apart, the ones a user made; ignores seeded categories', async () => {
    count.schedule.mockResolvedValueOnce(7).mockResolvedValueOnce(0)
    const snapshot = await new SequelizeStoreSetupReader().snapshot('store-1')

    expect(snapshot).toMatchObject({ activeSchedules: 7, customSchedules: 0, taxDefined: false, hasSales: true })
    expect((count.schedule.mock.calls[0][0] as { where: object }).where).toEqual({ idStore: 'store-1', schState: 1 })
    expect((count.schedule.mock.calls[1][0] as { where: Record<symbol, unknown> }).where[Op.or]).toEqual(expect.arrayContaining([BY_USER]))
    expect(whereOf(count.category)[Op.or]).toEqual([BY_USER])
  })

  it('counts a seeded category that already has active products', async () => {
    usedCategories.mockResolvedValueOnce([{ carProId: 'seed-cat' }])
    await new SequelizeStoreSetupReader().snapshot('store-1')
    const query = usedCategories.mock.calls[0][0] as { attributes: string[], where: unknown }

    expect(query.attributes).toEqual(['carProId'])
    expect(query.where).toEqual({ pState: 1 }) // StateProduct.ACTIVE: only selling products
    expect(whereOf(count.category)[Op.or]).toEqual([BY_USER, { carProId: { [Op.in]: ['seed-cat'] } }])
  })

  it('does not count unavailable tables', async () => {
    await new SequelizeStoreSetupReader().snapshot('store-1')
    expect(whereOf(count.table)).toEqual({ tableState: { [Op.ne]: 0 } })
  })

  it('reads the dismissed flag and survives a config failure', async () => {
    getAll.mockResolvedValueOnce([{ key: 'dismissed', value: true }])
    expect((await new SequelizeStoreSetupReader().snapshot('store-1')).dismissed).toBe(true)

    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)

    getAll.mockRejectedValueOnce(new Error('db down'))
    expect((await new SequelizeStoreSetupReader().snapshot('store-1')).dismissed).toBe(false)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('reads the recipes answer, null when unanswered or on failure', async () => {
    getAll.mockResolvedValueOnce([{ key: 'usesRecipes', value: false }])
    expect((await new SequelizeStoreSetupReader().snapshot('store-1')).usesRecipes).toBe(false)
    getAll.mockResolvedValueOnce([{ key: 'dismissed', value: true }])
    expect((await new SequelizeStoreSetupReader().snapshot('store-1')).usesRecipes).toBeNull()
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)

    getAll.mockRejectedValueOnce(new Error('db down'))
    expect((await new SequelizeStoreSetupReader().snapshot('store-1')).usesRecipes).toBeNull()
    warn.mockRestore()
  })
})
