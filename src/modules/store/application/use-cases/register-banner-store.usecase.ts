import { isValidStoreId } from '../../../../shared/infrastructure/authorization/access-resolver'
import {
 removeFileQuietly, removeStoredImage, storeUploadedImage
} from '../../../../shared/infrastructure/storage/uploaded-image'
import { Store } from '../../domain/entities/store.entity'
import { StoreRepository } from '../../domain/repositories/store.repository'

interface RegisterBannerDTO {
  /** graphql-upload value. */
  bnImage: unknown
  /** Active store of the request, never the id sent by the client. */
  idStore: string
}

interface RegisterBannerResponse {
  success: boolean
  message: string
}

/** Files this use case writes: `<idStore>-…`. */
export const bannerPrefix = (idStore: string): string => `${idStore}-`

/**
 * Stores the banner and replaces the previous one. The file name comes from the store id and the
 * MIME type: neither the client's file name nor its extension reaches the disk.
 */
export class RegisterBannerUseCase {
  constructor(
    private readonly storeRepository: StoreRepository
  ) {}

  async execute(input: RegisterBannerDTO): Promise<RegisterBannerResponse> {
    const { bnImage, idStore } = input

    if (!isValidStoreId(idStore)) return { success: false, message: 'Comercio no válido.' }

    let newFilePath: string | null = null

    try {
      const store = await this.storeRepository.findById(idStore)

      if (!store) return { success: false, message: 'El comercio no existe.' }

      const stored = await storeUploadedImage({ image: bnImage, baseName: idStore })

      if (!stored.ok) return { success: false, message: stored.message }
      newFilePath = stored.filePath

      const updated = await this.storeRepository.update(idStore, { banner: stored.fileName } as Partial<Store>)

      if (!updated) throw new Error('BANNER_NOT_SAVED')
      await removeStoredImage(store.banner, bannerPrefix(idStore))

      return { success: true, message: 'El banner ha cambiado' }
    } catch (error) {
      if (newFilePath) await removeFileQuietly(newFilePath)
      console.error('RegisterBannerUseCase:', error)

      return { success: false, message: 'El banner no pudo cambiar' }
    }
  }
}
