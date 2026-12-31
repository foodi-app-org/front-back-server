import { removeStoredImage } from '../../../../shared/infrastructure/storage/uploaded-image'
import { Store } from '../../domain/entities/store.entity'
import { StoreRepository } from '../../domain/repositories/store.repository'
import { bannerPrefix } from './register-banner-store.usecase'

interface DeleteBannerResponse {
  success: boolean
  message: string
}

/** Clears the banner of the active store and deletes its file, only if this app wrote it. */
export class DeleteBannerUseCase {
  constructor(
    private readonly storeRepository: StoreRepository
  ) {}

  async execute(idStore: string): Promise<DeleteBannerResponse> {
    try {
      const store = await this.storeRepository.findById(idStore)

      if (!store) return { success: false, message: 'El comercio no existe.' }

      const updated = await this.storeRepository.update(idStore, { banner: '' } as Partial<Store>)

      if (!updated) throw new Error('BANNER_NOT_SAVED')
      await removeStoredImage(store.banner, bannerPrefix(idStore))

      return { success: true, message: 'El banner ha cambiado' }
    } catch (error) {
      console.error('DeleteBannerUseCase:', error)

      return { success: false, message: 'El banner no pudo cambiar' }
    }
  }
}
