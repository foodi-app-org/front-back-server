import { SequelizeCategoryStoreModel } from '../infrastructure/repositories/sequelize-model'
import { SequelizeCategoryStoreRepository } from '../infrastructure/repositories/sequelize-user.controller.repository'

const row = {
  catStore: 'c1',
  cName: 'Restaurante de Carnes',
  csDescription: 'Cortes de carne premium y parrilladas',
  cState: 1,
  cPathImage: '/a.jpg',
  createdAt: new Date(0),
  updatedAt: new Date(0)
}

/** Regression: name and description were passed to the entity in swapped order. */
describe('SequelizeCategoryStoreRepository', () => {
  const expected = { cName: row.cName, csDescription: row.csDescription }
  const repository = new SequelizeCategoryStoreRepository('public')

  beforeEach(() => {
    jest.spyOn(SequelizeCategoryStoreModel, 'schema').mockReturnValue({
      create: jest.fn().mockResolvedValue(row),
      findAll: jest.fn().mockResolvedValue([row]),
      findOne: jest.fn().mockResolvedValue(row)
    } as unknown as ReturnType<typeof SequelizeCategoryStoreModel.schema>)
  })
  afterEach(() => jest.restoreAllMocks())

  it('keeps name and description in place when reading and creating', async () => {
    expect(await repository.findByID('c1')).toMatchObject(expected)
    expect((await repository.getAll())[0]).toMatchObject(expected)
    expect(await repository.create({ ...row })).toMatchObject(expected)
  })
})
