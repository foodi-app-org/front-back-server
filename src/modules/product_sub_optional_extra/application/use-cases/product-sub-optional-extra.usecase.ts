import { IProductOptionalExtraRepo } from '../../../product_optional_extra/domain/repositories/product-optional-extra.repository'
import { findDuplicateOption, ProductSubOptionalExtra, StateProductSubOptionalExtra } from '../../domain/entities/product-sub-optional-extra.entity'
import { IProductSubOptionalExtraRepo } from '../../domain/repositories/product-optional-extra.repository'



export type CreateProductSubOptionalInput = Partial<ProductSubOptionalExtra>

export interface UseCaseResponse<T = any> {
  success: boolean
  message: string
  data?: T | null
  errors?: { message: string; path?: string }[]
}

/**
 * Use case for creating or updating sub optional product extras
 */
export class CreateProductSubOptionalUseCase {
  constructor(
    private readonly repo: IProductSubOptionalExtraRepo,
    // Se conserva en la firma por compatibilidad con el wiring existente.
    _productOptionalRepo?: IProductOptionalExtraRepo
  ) { }

  async execute(input: CreateProductSubOptionalInput, idStore: string): Promise<UseCaseResponse> {
    try {
      const name = String(input.OptionalSubProName ?? '').trim().replace(/\s+/g, ' ')
      if (name.length < 2) {
        return { success: false, message: 'El nombre de la opción debe tener al menos 2 caracteres.', errors: [{ message: 'too short', path: 'OptionalSubProName' }] }
      }
      // Una lista no puede repetir opciones (mismo nombre sin importar mayúsculas/espacios).
      const siblings = await this.repo.getAllByExtraCode(String(input.exCodeOptionExtra ?? '')) ?? []
      if (findDuplicateOption(siblings, name)) {
        return { success: false, message: `«${name}» ya está en esta lista.`, errors: [{ message: 'duplicate', path: 'OptionalSubProName' }] }
      }

      const entity = new ProductSubOptionalExtra({
        exCode: input.exCode ?? '',
        exCodeOptionExtra: input.exCodeOptionExtra ?? '',
        OptionalSubProName: name,
        pId: input.pId ?? '',
        idStore: idStore,
        state: StateProductSubOptionalExtra.ACTIVE,
        createdAt: new Date(),
        updatedAt: new Date()
      })

      // `numbersOptionalOnly` es el máximo que el CLIENTE puede elegir, no un
      // tope de opciones en la lista: una lista "elige 1" puede tener N opciones.
      const created = await this.repo.create(entity)

      return { success: true, message: 'Sub optional extra created', data: created }
    } catch (err) {
      return { success: false, message: err instanceof Error ? err.message : 'Unexpected error' }
    }
  }
}
