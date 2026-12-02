import { findDuplicateOption, ProductSubOptionalExtra } from '../../domain/entities/product-sub-optional-extra.entity'
import { IProductSubOptionalExtraRepo } from '../../domain/repositories/product-optional-extra.repository'

export interface InputUpdateProductSubOptionalUseCase {
  opSubExPid: string
  OptionalSubProName?: string
  isCustomSubOpExPid?: boolean
  exCodeOptionExtra?: string
}

export interface UseCaseResponse<T = any> {
  success: boolean
  message: string
  data?: T | null
  errors?: { message: string; path?: string }[]
}

/**
 * Use case for updating sub optional product extras.
 */
export class UpdateProductSubOptionalUseCase {
  constructor(
    private readonly repo: IProductSubOptionalExtraRepo,
  ) {}

  async execute(
    input: InputUpdateProductSubOptionalUseCase,
    _idStore: string
  ): Promise<UseCaseResponse<ProductSubOptionalExtra>> {
    try {
      const { opSubExPid } = input
      if (!opSubExPid) {
        return {
          success: false,
          message: 'El identificador del subextra es obligatorio.',
          data: null
        }
      }

      // La UI identifica cada opción por su exCode (y a veces lo marca como "custom"):
      // se busca primero por exCode y, si no existe, por la clave primaria. El flag no
      // es fiable para decidir el campo; sin esto la edición fallaba en silencio.
      const current = await this.repo.findByCode(opSubExPid) ?? await this.repo.finByopSubExPid(opSubExPid)
      if (!current) {
        return {
          success: false,
          message: 'No se encontró el subextra que deseas actualizar.',
          data: null
        }
      }
    

      // Renombrar no puede dejar dos opciones iguales en la misma lista.
      if (input.OptionalSubProName !== undefined) {
        const name = String(input.OptionalSubProName).trim().replace(/\s+/g, ' ')
        if (name.length < 2) {
          return { success: false, message: 'El nombre de la opción debe tener al menos 2 caracteres.', data: null }
        }
        const siblings = await this.repo.getAllByExtraCode(String(current.exCodeOptionExtra ?? '')) ?? []
        if (findDuplicateOption(siblings, name, String(current.opSubExPid ?? current.exCode ?? ''))) {
          return { success: false, message: `«${name}» ya está en esta lista.`, data: null }
        }
        input = { ...input, OptionalSubProName: name }
      }

      // Solo campos editables: el input trae el identificador y el flag, que no deben
      // escribirse sobre la fila (opSubExPid es la clave primaria).
      const updated = await this.repo.updateByOpSubExPid(String(current.opSubExPid), {
        OptionalSubProName: input.OptionalSubProName,
        updatedAt: new Date()
      })

      if (!updated) {
        return {
          success: false,
          message: 'No fue posible actualizar el subextra.',
          data: null
        }
      }

      return {
        success: true,
        message: 'Subextra actualizado correctamente.',
        data: updated
      }
    } catch (err) {
      console.log(err)
      return {
        success: false,
        message: err instanceof Error ? err.message : 'Unexpected error',
        data: null
      }
    }
  }
}