import { isTaxCode } from '@modules/taxes/domain/tax-catalog'

import { CategoryProductRepository } from '../../../category_products/domain/repositories/category_products.repository'
import { DisableProductError } from '../../../stock/application/use-cases/disable-product-inventory.usecase'
import { IProduct, Product } from '../../domain/entities/products.entity'
import { DUPLICATE_BARCODE_MESSAGE, DuplicateBarcodeError } from '../../domain/errors/duplicate-barcode.error'
import { ProductRepository,type ProductWriteGuard } from '../../domain/repositories/products.repository'
import { ProductChangedError } from '../../domain/services/product-edit-conflict'
import {
 CATEGORY_NOT_FOUND_MESSAGE, isCategoryUsable, stockLimitsProblem
} from '../../domain/services/product-rules'
import { diffProductTax } from '../../domain/services/product-tax-audit'
import { DUPLICATE_SKU_MESSAGE, normalizeSku } from '../../domain/services/sku.service'

/** Campos fiscales donde null significa "heredar de la tienda" (modules/taxes). */
/** Admiten null explícito: heredar (impuesto, tipo) o quitar el máximo de existencias o la unidad de medida. */
const NULLABLE_FIELDS = new Set(['taxCode', 'priceIncludesTax', 'itemType', 'maxStock', 'measureUnit'])
/** R5.07: tipo de ítem (solo dato; null = default por actividad). */
const ITEM_TYPES: ReadonlySet<unknown> = new Set(['BIEN', 'SERVICIO'])

/**
 * Input DTO to edit an existing product. `pId` identifies the product; the rest
 * of the fields are the (partial) values to update.
 */
export type EditProductDTO = IProduct & { pId: string }

interface EditProductResponse {
  success: boolean
  message: string
  data: Product | null
  /** R2.08: el cambio fiscal fue negado por permisos (el resolver responde FORBIDDEN). */
  /** FORBIDDEN, PRODUCT_CHANGED o el código de `DisableProductError`. */
  code?: string
}

/** R2.07/R2.08: quién edita y si puede cambiar la fiscalidad (mismo criterio que StoreSettings). */
export interface EditProductOptions {
  actorId?: string | null
  canEditTax?: boolean
  /** `inventory.approve`: puede sacar del catálogo un producto con unidades en cuentas abiertas. */
  canApprove?: boolean
  /** Valores que vio quien edita, por campo; ausente = cliente anterior, gana el último. */
  expected?: Record<string, unknown> | null
}

export const PRODUCT_TAX_FORBIDDEN_MESSAGE =
  'Solo el propietario con permiso de configuración puede cambiar el impuesto del producto.'

/**
 * Use case responsible for editing an existing product.
 *
 * Validates that the product exists, applies the provided fields and returns a
 * normalized `{ success, message, data }` response consumed by the GraphQL
 * `editProductFoods` resolver.
 */
export class EditProductUseCase {
  constructor(
    private readonly productRepository: ProductRepository,
    private readonly categoryRepository?: Pick<CategoryProductRepository, 'findById'>
  ) {}

  /**
   * Executes the product update.
   * @param input - Product fields to update. Must include `pId`.
   * @returns Normalized response with the updated product or an error message.
   */
  async execute(input: EditProductDTO, options: EditProductOptions = {}): Promise<EditProductResponse> {
    const { pId, ...rest } = input

    if (!pId) {
      return {
        success: false,
        message: 'El identificador del producto (pId) es requerido',
        data: null
      }
    }

    const existing = await this.productRepository.findById(pId)

    if (!existing) {
      return {
        success: false,
        message: 'El producto no existe',
        data: null
      }
    }

    // Only forward defined fields so we never overwrite columns with undefined.
    // Stock is NOT editable here: it only changes through inventory operations (entries, sales,
    // refunds) that lock the row, respect reservations and write the kardex and the outbox.
    // ProImage is NOT editable here either: it mirrors the gallery cover (catalog_images).
    // taxCode / priceIncludesTax admiten null explícito: vuelve a heredar el default de la tienda.
    const updates: Partial<Product> = Object.fromEntries(
      Object.entries(rest).filter(([key, value]) => value !== undefined &&
        (value !== null || NULLABLE_FIELDS.has(key)) &&
        key !== 'stock' && key !== 'previousStock' && key !== 'manageStock' && key !== 'ProImage')
    )

    // '' o blancos = heredar (null), igual que el cliente y resolveLineTax.
    if (typeof updates.taxCode === 'string' && !updates.taxCode.trim()) updates.taxCode = null
    if (updates.taxCode != null && !isTaxCode(updates.taxCode)) {
      return { success: false, message: `Categoría de impuesto inválida: ${String(updates.taxCode)}`, data: null }
    }
    if (updates.priceIncludesTax != null && typeof updates.priceIncludesTax !== 'boolean') {
      return { success: false, message: 'priceIncludesTax debe ser verdadero, falso o null', data: null }
    }
    if (updates.itemType != null && !ITEM_TYPES.has(updates.itemType)) {
      return { success: false, message: 'itemType debe ser BIEN, SERVICIO o null', data: null }
    }

    // R2.08: solo un cambio EFECTIVO de fiscalidad exige el permiso (reenviar el mismo valor, como
    // hace el formulario al editar el nombre, no). Por defecto se niega. R2.07: queda auditado.
    const taxChanges = diffProductTax(existing, updates)

    if (taxChanges.length && !options.canEditTax) {
      return { success: false, message: PRODUCT_TAX_FORBIDDEN_MESSAGE, data: null, code: 'FORBIDDEN' }
    }

    const problem = await this.catalogProblem(existing, updates)

    if (problem) return { success: false, message: problem, data: null }

    const guard: ProductWriteGuard = {
      ...(options.expected ? { expected: options.expected } : {}),
      ...(updates.pState !== undefined && Number(updates.pState) !== 1 ? { disable: { canApprove: options.canApprove === true } } : {})
    }
    const audit = taxChanges.length ? { changes: taxChanges, actorId: options.actorId ?? null, source: 'EDIT' as const } : undefined
    let updated: Product | null

    try {
      if (guard.expected || guard.disable) updated = await this.productRepository.update(pId, updates, audit, guard)
      else updated = audit ? await this.productRepository.update(pId, updates, audit) : await this.productRepository.update(pId, updates)
    } catch (error) {
      if (error instanceof ProductChangedError) return { success: false, message: error.message, data: null, code: 'PRODUCT_CHANGED' }
      if (error instanceof DisableProductError) return { success: false, message: error.message, data: null, code: error.code }
      if (error instanceof DuplicateBarcodeError) {
        return { success: false, message: error.message, data: null }
      }
      throw error
    }

    // Some drivers (e.g. SQLite via Sequelize) report 0 affected rows when the
    // submitted values match the stored ones, causing `update` to resolve null
    // even though the product exists and is already in the desired state. In
    // that case we still consider the operation successful and return the
    // current entity, avoiding a misleading "failed to update" message.
    return {
      success: true,
      message: 'Producto actualizado correctamente',
      data: updated ?? existing
    }
  }

  /** Reglas del catálogo sobre lo que cambia: categoría existente, códigos únicos y mínimo no mayor que el máximo. */
  private async catalogProblem(existing: Product, updates: Partial<Product>): Promise<string | null> {
    if (updates.minStock !== undefined || updates.maxStock !== undefined) {
      const limits = stockLimitsProblem(updates.minStock ?? existing.minStock, updates.maxStock === undefined ? existing.maxStock : updates.maxStock)

      if (limits) return limits
    }
    const category = updates.carProId ? String(updates.carProId) : ''

    if (category && category !== String(existing.carProId ?? '') && this.categoryRepository && !isCategoryUsable(await this.categoryRepository.findById(category))) {
      return CATEGORY_NOT_FOUND_MESSAGE
    }
    if (updates.pCode !== undefined) {
      const sku = normalizeSku(updates.pCode)
      const holder = sku && sku !== normalizeSku(existing.pCode) ? await this.productRepository.findCode(sku) : null

      if (holder && String(holder.pId) !== String(existing.pId)) return DUPLICATE_SKU_MESSAGE
      // Igual que al crear: el código se guarda normalizado, o el mismo escrito distinto pasaría por otro.
      if (sku) updates.pCode = sku
    }
    const barcode = String(updates.ProBarCode ?? '').trim()

    if (barcode && barcode !== String(existing.ProBarCode ?? '').trim()) {
      const holder = await this.productRepository.findAnyByProBarCode(barcode)

      if (holder && String(holder.pId) !== String(existing.pId)) return DUPLICATE_BARCODE_MESSAGE
    }

    return null
  }
}
