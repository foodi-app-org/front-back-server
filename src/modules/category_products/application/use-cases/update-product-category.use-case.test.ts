/**
 * @jest-environment node
 */
import { ProductCategory } from '../../domain/entities/category_products.entity'
import { CategoryProductRepository } from '../../domain/repositories/category_products.repository'
import { CATEGORY_TAX_FORBIDDEN_MESSAGE, UpdateProductCategoryUseCase } from './update-product-category.use-case'

const ID = 'cat-1'
const buildRepository = (duplicate: ProductCategory | null = null, updated = true) => ({
  getByName: jest.fn().mockResolvedValue(duplicate),
  update: jest.fn().mockResolvedValue(updated)
}) as unknown as jest.Mocked<CategoryProductRepository>

describe('UpdateProductCategoryUseCase', () => {
  it('normalizes and saves name and description', async () => {
    const repository = buildRepository()
    const result = await new UpdateProductCategoryUseCase(repository).execute({ carProId: ID, pName: '  Bebidas   frías ', ProDescription: ' Frías ' })

    expect(result.success).toBe(true)
    expect(repository.update).toHaveBeenCalledWith(ID, { pName: 'Bebidas frías', ProDescription: 'Frías' })
  })

  it('allows keeping its own name', async () => {
    const self = new ProductCategory({ carProId: ID, pName: 'Bebidas', pState: 1 })
    const result = await new UpdateProductCategoryUseCase(buildRepository(self)).execute({ carProId: ID, pName: 'Bebidas' })

    expect(result.success).toBe(true)
  })

  it('rejects a name used by another category', async () => {
    const other = new ProductCategory({ carProId: 'cat-2', pName: 'Bebidas', pState: 1 })
    const repository = buildRepository(other)
    const result = await new UpdateProductCategoryUseCase(repository).execute({ carProId: ID, pName: 'Bebidas' })

    expect(result).toEqual({ success: false, message: 'Ya existe una categoría con este nombre.' })
    expect(repository.update).not.toHaveBeenCalled()
  })

  it('si el nombre lo tiene una archivada dice dónde está', async () => {
    const other = new ProductCategory({ carProId: 'cat-2', pName: 'Bebidas', pState: -1 })
    const result = await new UpdateProductCategoryUseCase(buildRepository(other)).execute({ carProId: ID, pName: 'Bebidas' })

    expect(result).toEqual({ success: false, message: 'Ya existe una categoría archivada con este nombre. Restáurala desde «Archivadas» o usa otro nombre.' })
  })

  it.each([
    [{ pName: 'x' }, 'El nombre debe tener entre 2 y 120 caracteres.'],
    [{ pName: 'Bebidas', ProDescription: 'a'.repeat(1001) }, 'La descripción no puede superar los 1000 caracteres.'],
    [{ pName: 'Bebidas', ProDescription: 5 }, 'La descripción no es válida.']
  ])('validates %o', async (input, message) => {
    const result = await new UpdateProductCategoryUseCase(buildRepository()).execute({ carProId: ID, ...input })

    expect(result).toEqual({ success: false, message })
  })

  it('reports a missing category', async () => {
    const result = await new UpdateProductCategoryUseCase(buildRepository(null, false)).execute({ carProId: ID, pName: 'Bebidas' })

    expect(result).toEqual({ success: false, message: 'La categoría no existe.' })
  })

  describe('R5.01/R5.02 impuesto y actividad de la categoría', () => {
    const withFiscal = (taxCode: string | null = null, eaId: string | null = null) => {
      const repository = buildRepository()

      ;(repository as unknown as { findById: jest.Mock }).findById = jest.fn().mockResolvedValue(new ProductCategory({ carProId: ID, pName: 'Comidas', pState: 1, taxCode, eaId }))

      return repository
    }
    const storeActivity = jest.fn(async (eaId: string) => eaId === 'ea-5611')

    it('con permiso guarda taxCode y eaId de la tienda; "" = heredar (null)', async () => {
      const repository = withFiscal('IVA_19', null)
      const result = await new UpdateProductCategoryUseCase(repository, storeActivity)
        .execute({ carProId: ID, pName: 'Comidas', taxCode: '  ', eaId: 'ea-5611' }, { canEditTax: true })

      expect(result.success).toBe(true)
      expect(repository.update).toHaveBeenCalledWith(ID, { pName: 'Comidas', ProDescription: '', taxCode: null, eaId: 'ea-5611' })
    })

    it('sin permiso rechaza un cambio efectivo, pero acepta reenviar los mismos valores', async () => {
      const repository = withFiscal('INC_8', 'ea-5611')
      const denied = await new UpdateProductCategoryUseCase(repository, storeActivity).execute({ carProId: ID, pName: 'Comidas', taxCode: 'IVA_19' })

      expect(denied).toEqual({ success: false, message: CATEGORY_TAX_FORBIDDEN_MESSAGE })
      expect(repository.update).not.toHaveBeenCalled()
      const same = await new UpdateProductCategoryUseCase(repository, storeActivity).execute({ carProId: ID, pName: 'Comidas', taxCode: 'INC_8', eaId: 'ea-5611' })

      expect(same.success).toBe(true)
      expect(repository.update).toHaveBeenCalledWith(ID, { pName: 'Comidas', ProDescription: '' })
    })

    it('rechaza código desconocido y actividad ajena a la tienda', async () => {
      const repository = withFiscal()
      const useCase = new UpdateProductCategoryUseCase(repository, storeActivity)

      await expect(useCase.execute({ carProId: ID, pName: 'Comidas', taxCode: 'IVA_99' }, { canEditTax: true }))
        .resolves.toEqual({ success: false, message: 'La categoría de impuesto no es válida.' })
      await expect(useCase.execute({ carProId: ID, pName: 'Comidas', eaId: 'ea-otra' }, { canEditTax: true }))
        .resolves.toEqual({ success: false, message: 'La actividad económica no está registrada en la tienda.' })
      await expect(useCase.execute({ carProId: ID, pName: 'Comidas', eaId: 7 }, { canEditTax: true }))
        .resolves.toEqual({ success: false, message: 'La actividad económica no es válida.' })
      expect(repository.update).not.toHaveBeenCalled()
    })
  })
})
