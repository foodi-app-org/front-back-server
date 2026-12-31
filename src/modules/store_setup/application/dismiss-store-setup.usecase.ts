import { StoreSetupWriter } from '../domain/store-setup'

export class DismissStoreSetupUseCase {
  constructor(private readonly writer: StoreSetupWriter) {}

  async execute(idStore: string, actorId: string): Promise<{ success: boolean, message: string }> {
    if (!idStore) throw new Error('El comercio es requerido')
    if (!actorId) throw new Error('No fue posible identificar al usuario autenticado')
    await this.writer.dismiss(idStore, actorId)

    return { success: true, message: 'Configuración inicial pospuesta' }
  }
}
