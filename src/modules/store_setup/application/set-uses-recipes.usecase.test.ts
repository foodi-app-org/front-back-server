import { SetUsesRecipesUseCase } from './set-uses-recipes.usecase'

const writer = () => ({ dismiss: jest.fn(), setUsesRecipes: jest.fn().mockResolvedValue(undefined) })

describe('SetUsesRecipesUseCase', () => {
  it('persists the answer for the store', async () => {
    const w = writer()
    const result = await new SetUsesRecipesUseCase(w).execute('store-1', 'user-1', false)

    expect(w.setUsesRecipes).toHaveBeenCalledWith('store-1', 'user-1', false)
    expect(result.success).toBe(true)
  })

  it('rejects missing store, actor or a non-boolean answer', async () => {
    const w = writer()
    const useCase = new SetUsesRecipesUseCase(w)

    await expect(useCase.execute('', 'user-1', true)).rejects.toThrow()
    await expect(useCase.execute('store-1', '', true)).rejects.toThrow()
    await expect(useCase.execute('store-1', 'user-1', 'no' as unknown as boolean)).rejects.toThrow()
    expect(w.setUsesRecipes).not.toHaveBeenCalled()
  })
})
