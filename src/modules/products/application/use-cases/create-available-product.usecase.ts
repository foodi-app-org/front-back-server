import { AvailableProduct } from '../../domain/entities/available_product.entity'
import { ProductRepository } from '../../domain/repositories/products.repository'



/**
 * Input DTO to register one or more AvailableProducts
 */
export type RegisterAvailableProductDTO = AvailableProduct | AvailableProduct[]

/**
 * Standard response type for AvailableProduct use cases
 */
interface ResponseAvailableProduct {
  success: boolean
  message: string
  data: AvailableProduct | AvailableProduct[] | null
  errors?: { message: string; path?: string[] }[]
}

/**
 * Use case responsible for registering available products
 */
export class RegisterAvailableProductUseCase {
  constructor(
    private readonly productRepository: ProductRepository
  ) { }

  /**
   * Executes the use case to register one or multiple available products
   * @param input - available product(s) data
   * @returns Response with created AvailableProduct(s)
   */
  async execute(input: RegisterAvailableProductDTO): Promise<ResponseAvailableProduct> {
    try {
      if (!input) {
        return {
          success: false,
          message: 'Input data is required',
          data: null,
          errors: [{ message: 'No data provided', path: ['input'] }]
        }
      }

      // Normalize input into an array
      const products = Array.isArray(input) ? input : [input]

      if (!products.length) {
        return {
          success: true,
          message: 'No se registro el horario del producto',
          data: null,
          errors: [{ message: 'No products provided', path: ['input'] }]
        }
      }
      for (const prod of products) {
        // ✅ Validation: startDate must be less than endDate
        if (prod.startDate && prod.endDate) {
          const start = this.parseTime(prod.startDate)
          const end = this.parseTime(prod.endDate)

          if (start >= end) {
            return {
              success: false,
              message: 'Validation error: startDate must be less than endDate',
              data: null,
              errors: [{
                message: `Invalid time range: ${prod.startDate} - ${prod.endDate}`,
                path: ['startDate', 'endDate']
              }]
            }
          }
        }

        if (!Number.isInteger(prod.dayAvailable) || Number(prod.dayAvailable) < 0 || Number(prod.dayAvailable) > 6) {
          return {
            success: false,
            message: 'Indica el día de la semana de cada horario.',
            data: null,
            errors: [{ message: 'dayAvailable must be 0-6', path: ['dayAvailable'] }]
          }
        }

        // ✅ Validation: the referenced product must exist for this store.
        // Avoids a raw "FOREIGN KEY constraint failed" crash and returns a clear message.
        if (!prod.pId || !prod.idStore) {
          return {
            success: false,
            message: 'pId and idStore are required to register availability',
            data: null,
            errors: [{
              message: 'Missing pId or idStore',
              path: ['pId', 'idStore']
            }]
          }
        }

        const existingProduct = await this.productRepository.findByProductAndStore(
          prod.pId,
          prod.idStore
        )

        if (!existingProduct) {
          return {
            success: false,
            message: 'El producto no existe o no pertenece a esta tienda',
            data: null,
            errors: [{
              message: `Product not found: pId=${prod.pId}, idStore=${prod.idStore}`,
              path: ['pId']
            }]
          }
        }
      }
      // Todos los días validados antes de escribir: un horario inválido no deja días a medias.
      const createdProducts = await this.productRepository.registerAvailableDays(products)

      return {
        success: true,
        message: 'AvailableProduct(s) created successfully',
        data: Array.isArray(input) ? createdProducts : createdProducts[0]
      }
    } catch (error: any) {
      return {
        success: false,
        message: 'Unexpected error while creating AvailableProduct(s)',
        data: null,
        errors: [{ message: error.message, path: ['execute'] }]
      }
    }
  }
  /**
 * Utility to parse HH:mm string into minutes
 */
  private parseTime(time: string): number {
    const [hours, minutes] = time.split(':').map(Number)
    return hours * 60 + minutes
  }
}
