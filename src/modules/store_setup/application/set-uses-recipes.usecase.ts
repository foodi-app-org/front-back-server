import { StoreSetupWriter } from '../domain/store-setup'

export class SetUsesRecipesUseCase {
  constructor(private readonly writer: StoreSetupWriter) {}

  async execute(idStore: string, actorId: string, value: boolean): Promise<{ success: boolean, message: string }> {
    if (!idStore) throw new Error('El comercio es requerido')
    if (!actorId) throw new Error('No fue posible identificar al usuario autenticado')
    if (typeof value !== 'boolean') throw new Error('La respuesta debe ser sí o no')
    await this.writer.setUsesRecipes(idStore, actorId, value)

    return { success: true, message: value ? 'Recetas activadas' : 'Recetas desactivadas' }
  }
}
