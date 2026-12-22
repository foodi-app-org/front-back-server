import { StateProductOptionalExtra } from '../../domain/entities/product-optional-extra.entity'
import { IProductOptionalExtraRepo } from '../../domain/repositories/product-optional-extra.repository'

interface DeleteProductOptionalInput {
  code: string
  state?: StateProductOptionalExtra
}

export interface UseCaseResponse<T = any> {
  success: boolean
  message: string
  data?: T | null
  errors?: { message: string; path?: string }[]
}

/**
 * Elimina (state 1) o restaura (state 0) un grupo de opciones. Sus opciones conservan su propio estado.
 */
export class DeleteExtProductFoodsOptionalUseCase {
  constructor(
    private readonly repo: IProductOptionalExtraRepo
  ) {}

  async execute(
    input: DeleteProductOptionalInput
  ): Promise<UseCaseResponse> {
    try {
      // Un estado ausente no puede restaurar algo eliminado.
      if (input.state !== StateProductOptionalExtra.ACTIVE && input.state !== StateProductOptionalExtra.INACTIVE) {
        return { success: false, message: 'Indica si quieres eliminar o restaurar el grupo.', data: null }
      }
      const existing = await this.repo.findByCode(
        String(input.code)
      )

      if (!existing) {
        return {
          success: false,
          message: 'No se encontró el grupo de opciones.',
          data: null
        }
      }

      const active = StateProductOptionalExtra.ACTIVE

      const isActive = input.state === active

      const updated = await this.repo.updateByCode(
        String(existing.code),
        {
          updatedAt: new Date(),
          state: isActive
            ? StateProductOptionalExtra.INACTIVE
            : active
        }
      )

      const message = isActive
        ? 'Grupo eliminado. Puedes restaurarlo desde Complementos eliminados.'
        : 'Grupo restaurado.'

      return {
        success: true,
        message,
        data: updated
      }
    } catch (err) {
      return {
        success: false,
        message: err instanceof Error
          ? err.message
          : 'Ha ocurrido un error inesperado'
      }
    }
  }
}