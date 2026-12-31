import {
 ProductOptionalExtra, resolveSelectionRules, StateProductOptionalExtra
} from '../../domain/entities/product-optional-extra.entity'
import { IProductOptionalExtraRepo } from '../../domain/repositories/product-optional-extra.repository'

export type UpdateProductOptionalInput = Partial<ProductOptionalExtra>

export interface UseCaseResponse<T = any> {
  success: boolean
  message: string
  data?: T | null
  errors?: { message: string; path?: string }[]
}

/**
 * Use case for creating or updating product categories
 */
export class UpdateProductOptionalUseCase {
  constructor(
    private readonly repo: IProductOptionalExtraRepo
  ) {}

  async execute(
    input: UpdateProductOptionalInput,
    idStore: string
  ): Promise<UseCaseResponse> {
    try {
      // The admin UI sends `opExPid` equal to the short `code` for both create
      // and update. To tell them apart we look up an existing record by `code`:
      // if none exists we create, otherwise we update. This keeps creation
      // working even when `opExPid` is already populated by the client.
      const existing = input.code
        ? await this.repo.findByCode(String(input.code))
        : null

      // El código lo pone el equipo: si es de otro producto, guardarlo cambiaría el grupo ajeno.
      if (existing && String(existing.pId) !== String(input.pId ?? '')) {
        return { success: false, message: 'No fue posible guardar el grupo. Recarga la página e intenta de nuevo.', data: null }
      }
      if (existing && Number(existing.state) === StateProductOptionalExtra.INACTIVE) {
        return { success: false, message: `El grupo «${existing.OptionalProName}» está eliminado. Restáuralo desde Complementos eliminados para editarlo.`, data: null }
      }

      // Regla de selección: lo que no llegue en el input se toma del registro
      // existente, para que una edición parcial no pise mínimo/máximo.
      const minFromInput = input.numbersOptionalMin ??
        (input.required !== undefined ? undefined : existing?.numbersOptionalMin)
      let rules: ReturnType<typeof resolveSelectionRules>

      try {
        rules = resolveSelectionRules({
          numbersOptionalOnly: input.numbersOptionalOnly ?? existing?.numbersOptionalOnly,
          numbersOptionalMin: minFromInput,
          required: input.required ?? existing?.required
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Regla de selección inválida.'

        return { success: false, message, errors: [{ message, path: 'numbersOptionalMin' }] }
      }

      const entity = new ProductOptionalExtra({
        opExPid: input.opExPid,
        pId: input.pId ?? '',
        OptionalProName: input.OptionalProName ?? '',
        numbersOptionalOnly: rules.max,
        numbersOptionalMin: rules.min,
        code: input.code ?? '',
        required: rules.required,
        idStore
      })

      if (!existing) {
        const created = await this.repo.create(entity)

        return {
          success: true,
          message: 'Grupo creado.',
          data: created
        }
      }

      // Update by `code` (the value we just matched on) rather than `opExPid`,
      // since the stored primary key may differ from the short client code.
      const updated = await this.repo.updateByCode(
        existing.code,
        {
          OptionalProName: input.OptionalProName,
          numbersOptionalOnly: rules.max,
          numbersOptionalMin: rules.min,
          required: rules.required,
          updatedAt: new Date()
        }
      )

      return {
        success: true,
        message: 'Grupo actualizado.',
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
