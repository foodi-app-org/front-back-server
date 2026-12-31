/**
 * @jest-environment node
 */
import { ProductCategory } from '../../domain/entities/category_products.entity'
import { CategoryProductRepository } from '../../domain/repositories/category_products.repository'
import { ChangeCategoryStateUseCase } from './change-category-state.use-case'

const ID = 'cat-1'
const category = (pState: number) => new ProductCategory({ carProId: ID, pName: 'Bebidas', pState })
const buildRepository = (current: ProductCategory | null) => ({
  findById: jest.fn().mockResolvedValue(current),
  setState: jest.fn().mockResolvedValue(true)
}) as unknown as jest.Mocked<CategoryProductRepository>

describe('ChangeCategoryStateUseCase', () => {
  it('archives a category without touching anything else', async () => {
    const repository = buildRepository(category(1))
    const result = await new ChangeCategoryStateUseCase(repository).archive(ID)

    expect(result.success).toBe(true)
    expect(repository.setState).toHaveBeenCalledWith(ID, -1)
  })

  it('archiving twice is a no-op', async () => {
    const repository = buildRepository(category(-1))

    expect((await new ChangeCategoryStateUseCase(repository).archive(ID)).success).toBe(true)
    expect(repository.setState).not.toHaveBeenCalled()
  })

  it('restores an archived category as active', async () => {
    const repository = buildRepository(category(-1))

    expect((await new ChangeCategoryStateUseCase(repository).restore(ID)).success).toBe(true)
    expect(repository.setState).toHaveBeenCalledWith(ID, 1)
  })

  it('only restores archived categories', async () => {
    const repository = buildRepository(category(0))

    expect(await new ChangeCategoryStateUseCase(repository).restore(ID)).toEqual({ success: false, message: 'La categoría no está archivada.' })
    expect(repository.setState).not.toHaveBeenCalled()
  })

  it('reports a missing category', async () => {
    expect((await new ChangeCategoryStateUseCase(buildRepository(null)).archive(ID)).message).toBe('La categoría no existe.')
  })
})
