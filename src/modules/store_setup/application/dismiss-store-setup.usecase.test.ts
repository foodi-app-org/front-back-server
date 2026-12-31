import { DismissStoreSetupUseCase } from './dismiss-store-setup.usecase'

describe('DismissStoreSetupUseCase', () => {
  it('persists the dismissal for the store with the acting user', async () => {
    const writer = { dismiss: jest.fn().mockResolvedValue(undefined), setUsesRecipes: jest.fn() }
    const result = await new DismissStoreSetupUseCase(writer).execute('store-1', 'user-1')

    expect(writer.dismiss).toHaveBeenCalledWith('store-1', 'user-1')
    expect(result).toEqual({ success: true, message: 'Configuración inicial pospuesta' })
  })

  it('rejects a missing store or user without writing', async () => {
    const writer = { dismiss: jest.fn(), setUsesRecipes: jest.fn() }

    await expect(new DismissStoreSetupUseCase(writer).execute('', 'user-1')).rejects.toThrow('El comercio es requerido')
    await expect(new DismissStoreSetupUseCase(writer).execute('store-1', '')).rejects.toThrow('usuario')
    expect(writer.dismiss).not.toHaveBeenCalled()
  })
})
