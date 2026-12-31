import { PRODUCT_PLACEHOLDER_IMAGE } from '../../../catalog_images/domain/catalog-image'
import { CategoryProductRepository } from '../../../category_products/domain/repositories/category_products.repository'
import { DisableProductError } from '../../../stock/application/use-cases/disable-product-inventory.usecase'
import { IProduct, Product } from '../../domain/entities/products.entity'
import { DUPLICATE_BARCODE_MESSAGE, DuplicateBarcodeError } from '../../domain/errors/duplicate-barcode.error'
import { ProductRepository } from '../../domain/repositories/products.repository'
import { generateUniqueEAN13Barcode } from '../../domain/services/barcode.service'
import {
 CATEGORY_NOT_FOUND_MESSAGE, isCategoryUsable, stockLimitsProblem
} from '../../domain/services/product-rules'
import { diffProductTax } from '../../domain/services/product-tax-audit'
import {
  buildSkuPrefix,
  DUPLICATE_SKU_MESSAGE,
  generateUniqueSku,
  normalizeSku
} from '../../domain/services/sku.service'

/**
 * Input DTO to create a new Product.
 */
export type CreateProductDTO = IProduct & {
  /** Identifica el alta: es el `pId` con que se guarda, así que su clave primaria impide crearla dos veces. */
  createKey?: string | null
}

interface ResponseOrderStatusType {
  success: boolean
  message: string
  data: Product | null
  /** El alta ya se había hecho con el mismo `createKey`. */
  replayed?: boolean
}

/**
 * Use case responsible for creating a new product.
 */
export class CreateProductTypeUseCase {
  constructor(
    private readonly productRepository: ProductRepository,
    private readonly categoryProductRepository: CategoryProductRepository
  ) {}

  /** Alta ya guardada con este `createKey` (en cualquier estado), o null. */
  private async findReplay(createKey: string | null, idStore: string | undefined): Promise<ResponseOrderStatusType | null> {
    if (!createKey) return null
    const existing = await this.productRepository.findByProductAndStore(createKey, idStore ?? '')

    return existing ? { success: true, replayed: true, message: 'El producto ya estaba creado.', data: existing } : null
  }

  /**
   * Executes the use case to create a new product.
   *
   * @param input - Product data.
   * @returns The created or updated product.
   */
  async execute(
    { createKey: requestedKey, ...input }: CreateProductDTO,
    audit: { actorId?: string | null, source?: 'CREATE' | 'BULK', canApprove?: boolean } = {}
  ): Promise<ResponseOrderStatusType | null> {
    // Con `pId` la mutación cambia el estado de un producto existente: no es un alta.
    const createKey = input.pId ? null : requestedKey || null

    try {
      const replay = await this.findReplay(createKey, input.idStore)

      if (replay) return replay
      const newProduct = new Product(input)
      // 1. Check whether the product already exists by ID.
      const existing = input.pId
        ? await this.productRepository.findById(String(input.pId)) ?? await this.productRepository.findByProductAndStore(String(input.pId), input.idStore ?? '')
        : null

      if (existing) {
        // Con `pState` queda en ese estado; sin él, desactiva el que está activo. Repetir no lo devuelve.
        const pState = input.pState ?? (Number(existing.pState) === 1 ? 0 : Number(existing.pState))
        const updated = await this.productRepository.updateStatusProduct(String(existing.pId), pState, { canApprove: audit.canApprove === true })

        return updated
          ? { success: true, message: pState === 1 ? 'Producto restaurado.' : 'Producto desactivado.', data: updated }
          : { success: false, message: 'El producto ya no existe.', data: null }
      }

      const limits = stockLimitsProblem(newProduct.minStock, newProduct.maxStock)

      if (limits) return { success: false, message: limits, data: null }
      if (input.carProId && !isCategoryUsable(await this.categoryProductRepository.findById(String(input.carProId)))) {
        return { success: false, message: CATEGORY_NOT_FOUND_MESSAGE, data: null }
      }

      // 2. Validate the provided barcode.
      const providedBarCode = `${newProduct?.ProBarCode ?? ''}`.trim()
      const idStore = newProduct?.idStore

      if (providedBarCode) {
        const existingProductByProBarCode =
          await this.productRepository.findAnyByProBarCode(
            providedBarCode,
            idStore
          )

        if (existingProductByProBarCode) {
          // El otro envío de esta misma alta pudo guardarse entre la primera consulta y esta.
          const simultaneous = await this.findReplay(createKey, input.idStore)

          if (simultaneous) return simultaneous

          return {
            success: false,
            message: DUPLICATE_BARCODE_MESSAGE,
            data: existingProductByProBarCode
          }
        }
      } else {
        // 3. Generate a unique internal EAN-13 barcode.
        newProduct.ProBarCode = await generateUniqueEAN13Barcode(
          async (barcode) => {
            const found = await this.productRepository.findAnyByProBarCode(
              barcode,
              idStore
            )

            return Boolean(found)
          }
        )
      }

      // 4. Resolve the default category.
      const category = await this.categoryProductRepository.getByName(
        process.env.DEFAULT_CATEGORY ?? ''
      )
      // 5. Prepare the product for creation.
      const productToCreate = input.carProId
        ? newProduct
        : {
            ...newProduct,
            carProId: category?.carProId
          }

      // The image is managed by the gallery (catalog_images): a new product only
      // accepts no image or the placeholder, never an arbitrary file/URL.
      if (createKey) productToCreate.pId = createKey
      if (productToCreate.ProImage) productToCreate.ProImage = PRODUCT_PLACEHOLDER_IMAGE

      // 6. SKU (pCode): manual si llega (único en la tienda) o generado {CAT}-{NNNNNN}.
      const manualSku = normalizeSku(input.pCode)
      const skuExists = async (sku: string): Promise<boolean> =>
        Boolean(await this.productRepository.findCode(sku))

      if (manualSku) {
        if (await skuExists(manualSku)) {
          const simultaneous = await this.findReplay(createKey, input.idStore)

          if (simultaneous) return simultaneous

          return { success: false, message: DUPLICATE_SKU_MESSAGE, data: null }
        }
        productToCreate.pCode = manualSku
      } else {
        const categoryId = productToCreate.carProId
        const productCategory = categoryId
          ? await this.categoryProductRepository.findById(String(categoryId))
          : null

        productToCreate.pCode = await generateUniqueSku({
          prefix: buildSkuPrefix(productCategory?.pName),
          lastSequence: await this.productRepository.getLastSkuSequence(),
          exists: skuExists
        })
      }

      // 7. Persist the product.
      // R2.07: la fiscalidad explícita del producto nuevo queda auditada en la misma transacción.
      const taxChanges = diffProductTax(null, productToCreate)
      const created = taxChanges.length
        ? await this.productRepository.create(productToCreate, { changes: taxChanges, actorId: audit.actorId ?? null, source: audit.source ?? 'CREATE' })
        : await this.productRepository.create(productToCreate)

      if (!created) {
        return {
          success: false,
          message: 'Failed to create product status type',
          data: null
        }
      }

      return {
        success: true,
        message: 'product created successfully',
        data: created
      }
    } catch (error) {
      // Dos envíos simultáneos de la misma alta: el segundo choca con la clave primaria y devuelve el primero.
      const replay = await this.findReplay(createKey, input.idStore).catch(() => null)

      if (replay) return replay
      if (error instanceof DisableProductError) return { success: false, message: error.message, data: null }
      // A concurrent request created the same barcode after our check.
      if (error instanceof DuplicateBarcodeError) {
        return { success: false, message: error.message, data: null }
      }
      console.error(
        'CreateProductTypeUseCase.execute:',
        error
      )

      throw error instanceof Error
        ? error
        : new Error(String(error))
    }
  }
}
