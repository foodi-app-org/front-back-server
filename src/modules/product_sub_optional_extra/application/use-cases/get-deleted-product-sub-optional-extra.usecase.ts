import { IProductSubOptionalExtraRepo } from '../../domain/repositories/product-optional-extra.repository'

/** Opciones eliminadas (borrado lógico) de un producto, con el grupo al que pertenecían. */
export class GetDeletedSubOptionalUseCase {
  constructor (private readonly repo: IProductSubOptionalExtraRepo) {}

  async execute (pId: string) {
    try {
      const id = String(pId ?? '').trim()

      return { success: true, message: 'Deleted options retrieved successfully', data: id === '' ? [] : await this.repo.getDeletedByProductId(id) }
    } catch (err) {
      return { success: false, message: err instanceof Error ? err.message : 'Unexpected error', data: [] }
    }
  }
}
