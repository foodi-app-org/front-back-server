import { CategoryProductRepository } from '../../domain/repositories/category_products.repository'

/** Category lifecycle states (`pState`). */
export const CATEGORY_STATE = {
  ARCHIVED: -1,
  INACTIVE: 0,
  ACTIVE: 1
} as const

export interface ChangeCategoryStateResponse {
  success: boolean
  message: string
}

/**
 * Archives ("deletes") or restores a category. Archiving is a soft delete:
 * products keep their `carProId` (sales/report history stays consistent) and the
 * category image is kept so a restore brings everything back.
 */
export class ChangeCategoryStateUseCase {
  constructor (private readonly repository: CategoryProductRepository) {}

  async archive (carProId: string): Promise<ChangeCategoryStateResponse> {
    return await this.change(carProId, CATEGORY_STATE.ARCHIVED, 'Categoría eliminada. Puedes restaurarla desde «Archivadas».')
  }

  async restore (carProId: string): Promise<ChangeCategoryStateResponse> {
    return await this.change(carProId, CATEGORY_STATE.ACTIVE, 'Categoría restaurada.', true)
  }

  private async change (
    carProId: string,
    pState: number,
    successMessage: string,
    onlyIfArchived = false
  ): Promise<ChangeCategoryStateResponse> {
    if (typeof carProId !== 'string' || carProId.trim() === '') {
      return { success: false, message: 'La categoría es obligatoria.' }
    }
    try {
      const category = await this.repository.findById(carProId)

      if (!category) return { success: false, message: 'La categoría no existe.' }
      if (onlyIfArchived && category.pState !== CATEGORY_STATE.ARCHIVED) {
        return { success: false, message: 'La categoría no está archivada.' }
      }
      if (category.pState === pState) return { success: true, message: successMessage }
      const updated = await this.repository.setState(carProId, pState)

      return updated
        ? { success: true, message: successMessage }
        : { success: false, message: 'La categoría no existe.' }
    } catch {
      return { success: false, message: 'No fue posible actualizar la categoría.' }
    }
  }
}
