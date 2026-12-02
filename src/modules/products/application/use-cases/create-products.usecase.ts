
import { PRODUCT_PLACEHOLDER_IMAGE } from '../../../catalog_images/domain/catalog-image'
import { diffProductTax } from '../../domain/services/product-tax-audit'
import { CategoryProductRepository } from '../../../category_products/domain/repositories/category_products.repository'
import { IProduct, Product } from '../../domain/entities/products.entity'
import { DUPLICATE_BARCODE_MESSAGE, DuplicateBarcodeError } from '../../domain/errors/duplicate-barcode.error'
import { ProductRepository } from '../../domain/repositories/products.repository'
import { generateUniqueEAN13Barcode } from '../../domain/services/barcode.service'
import {
  buildSkuPrefix,
  DUPLICATE_SKU_MESSAGE,
  generateUniqueSku,
  normalizeSku
} from '../../domain/services/sku.service'

/**
 * Input DTO to create a new Product.
 */
export type CreateProductDTO = IProduct

interface ResponseOrderStatusType {
  success: boolean
  message: string
  data: Product | null
}

/**
 * Use case responsible for creating a new product.
 */
export class CreateProductTypeUseCase {
  constructor(
    private readonly productRepository: ProductRepository,
    private readonly categoryProductRepository: CategoryProductRepository
  ) {}

  /**
   * Executes the use case to create a new product.
   *
   * @param input - Product data.
   * @returns The created or updated product.
   */
  async execute(
    input: CreateProductDTO,
    audit: { actorId?: string | null, source?: 'CREATE' | 'BULK' } = {}
  ): Promise<ResponseOrderStatusType | null> {
    try {
      const newProduct = new Product(input)

      // 1. Check whether the product already exists by ID.
      const existingProductById = await this.productRepository.findById(
        newProduct?.pId ?? ''
      )

      if (existingProductById) {
        const updated = await this.productRepository.update(
          String(existingProductById.pId),
          {
            pState: Number(
              existingProductById.pState === 1 ? 0 : 1
            )
          }
        )

        if (updated) {
          return {
            success: true,
            message: 'Product with this ID already exists and has been updated',
            data: updated
          }
        }

        return {
          success: true,
          message: 'Product with this ID already exists, updating data',
          data: existingProductById
        }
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
      if (productToCreate.ProImage) productToCreate.ProImage = PRODUCT_PLACEHOLDER_IMAGE

      // 6. SKU (pCode): manual si llega (único en la tienda) o generado {CAT}-{NNNNNN}.
      const manualSku = normalizeSku(input.pCode)
      const skuExists = async (sku: string): Promise<boolean> =>
        Boolean(await this.productRepository.findCode(sku))
      if (manualSku) {
        if (await skuExists(manualSku)) {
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
