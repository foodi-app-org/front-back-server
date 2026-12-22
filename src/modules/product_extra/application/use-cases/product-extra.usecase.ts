import { ProductExtra, StateProductExtra } from '../../domain/entities/product-optional-extra.entity'
import { IProductExtraRepo } from '../../domain/repositories/product-optional-extra.repository'

export type UpdateProductExtraInput = Partial<ProductExtra> & { createKey?: string | null }

export interface UseCaseResponse<T = any> {
  success: boolean
  message: string
  data?: T | null
  errors?: { message: string; path?: string }[]
  /** `exPid` de los que ya existían por repetir el alta: su existencia inicial ya está en el kardex. */
  replayed?: string[]
}

/**
 * Use case for creating or updating optional product extras
 */
export class CreateProductOptionalUseCase {
  constructor(
    private readonly repo: IProductExtraRepo
  ) {}

  /**
   * Execute the creation/update of multiple product extras
   * @param input - List of product extras to update/create
   * @param idStore - Store identifier
   * @param transaction - Caller's transaction, so the extras and their first kardex row commit together
   * @returns UseCaseResponse containing an array of created/updated product extras
   */
  async execute(input: UpdateProductExtraInput[], idStore: string, transaction?: unknown): Promise<UseCaseResponse> {
    try {
      if (input.length === 0) {
        return {
          success: false,
          message: 'No product extras provided',
          errors: [],
          data: []
        }
      }
      
      const results: ProductExtra[] = []

      const replayed: string[] = []

      for (const item of input) {
        const saved = item.createKey ? await this.repo.findById(item.createKey, transaction) : null
        if (saved) {
          if (String(saved.pId) !== String(item.pId)) throw new Error('No fue posible crear el complemento. Recarga la página e intenta de nuevo.')
          // La misma alta con otros datos: la primera ya se guardó y dar por buena la segunda perdería el cambio.
          if (String(saved.extraName) !== String(item.extraName ?? '') || Number(saved.extraPrice) !== Number(item.extraPrice) ||
            Boolean(saved.manageStock) !== Boolean(item.manageStock) || (Boolean(item.manageStock) && Number(saved.stock) !== Number(item.stock ?? 0))) {
            throw new Error(`«${String(saved.extraName)}» ya se había guardado en el intento anterior. Recarga la página y edítalo desde la lista.`)
          }
          results.push(saved)
          replayed.push(String(saved.exPid))
          continue
        }
        const entity = new ProductExtra({
          ...(item.createKey ? { exPid: item.createKey } : {}),
          pId: item.pId ?? '',
          extraName: item.extraName ?? '',
          idStore,
          extraPrice: item.extraPrice,
          exState: StateProductExtra.ACTIVE,
          required: item.required ?? 0,
          manageStock: item.manageStock ?? false,
          stock: item.stock,
          previousStock: item.previousStock
        })
        const updated = await this.repo.create(entity, transaction)
        if (updated) {
          results.push(updated)
        }
      }

      if (results.length > 0) {
        return {
          success: true,
          message: 'Product extras created successfully',
          errors: [],
          data: results,
          replayed
        }
      }

      return {
        success: false,
        message: 'No product extras were created',
        errors: [],
        data: []
      }
    } catch (err) {
      return {
        success: false,
        message: err instanceof Error ? err.message : 'Unexpected error',
        errors: [{ message: err instanceof Error ? err.message : 'Unexpected error' }],
        data: []
      }
    }
  }
}
