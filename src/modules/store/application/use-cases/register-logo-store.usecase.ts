import { isValidStoreId } from '../../../../shared/infrastructure/authorization/access-resolver'
import {
 removeFileQuietly, removeStoredImage, storeUploadedImage
} from '../../../../shared/infrastructure/storage/uploaded-image'
import { LogDanger } from '../../../../shared/utils/logger.utils'
import { Store } from '../../domain/entities/store.entity'
import { StoreRepository } from '../../domain/repositories/store.repository'

interface RegisterLogoDTO {
  logo: unknown
  idStore: string
}

interface RegisterLogoResponse {
  success: boolean
  message: string
  data?: string
}

const FAILED_MESSAGE = 'Something went wrong while uploading the logo'

/**
 * Stores the logo of a store. The extension comes from the image type and SVG is not accepted: opened on
 * its own it would run scripts with the session of whoever opens it.
 */
export class RegisterLogoUseCase {
  constructor(
    private readonly storeRepository: StoreRepository
  ) {}

  async execute(input: RegisterLogoDTO): Promise<RegisterLogoResponse> {
    const { logo, idStore } = input

    if (!isValidStoreId(idStore)) return { success: false, message: 'Store ID is required' }

    let newFilePath: string | null = null

    try {
      const store = await this.storeRepository.findById(idStore)

      if (!store) return { success: false, message: 'Store not found', data: '' }

      const stored = await storeUploadedImage({ image: logo, baseName: `store_${idStore}` })

      if (!stored.ok) return { success: false, message: stored.message }
      newFilePath = stored.filePath

      const updated = await this.storeRepository.update(idStore, { Image: stored.fileName } as Partial<Store>)

      if (!updated) throw new Error('LOGO_NOT_SAVED')
      await removeStoredImage(store.Image, `store_${idStore}`)

      return { success: true, message: 'Logo uploaded successfully', data: stored.fileName }
    } catch (error) {
      if (newFilePath) await removeFileQuietly(newFilePath)
      LogDanger(`Error uploading logo: ${error instanceof Error ? error.message : String(error)}`)

      return { success: false, message: FAILED_MESSAGE }
    }
  }
}
