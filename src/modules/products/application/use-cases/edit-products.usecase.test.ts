import { Product } from '../../domain/entities/products.entity'
import { ProductRepository } from '../../domain/repositories/products.repository'
import { EditProductUseCase } from './edit-products.usecase'

describe('EditProductUseCase', () => {
  it('ignora ProImage: la imagen solo cambia por la galería (catalog_images)', async () => {
    const existing = { pId: 'p-1', pName: 'Viejo', ProImage: 'img-product-p-1-1.webp' } as Product
    const repository = {
      findById: jest.fn().mockResolvedValue(existing),
      update: jest.fn().mockResolvedValue(existing)
    } as unknown as jest.Mocked<ProductRepository>
    const result = await new EditProductUseCase(repository).execute({ pId: 'p-1', pName: 'Nuevo', ProImage: '../../secreto.png' } as any)

    expect(result.success).toBe(true)
    expect(repository.update).toHaveBeenCalledWith('p-1', { pName: 'Nuevo' })
  })

  const repoWith = (existing: Product) => ({
    findById: jest.fn().mockResolvedValue(existing),
    update: jest.fn().mockResolvedValue(existing)
  }) as unknown as jest.Mocked<ProductRepository>

  it('persiste taxCode/priceIncludesTax y acepta null para volver a heredar de la tienda', async () => {
    const repository = repoWith({ pId: 'p-1', pName: 'X' } as Product)

    await new EditProductUseCase(repository).execute({ pId: 'p-1', taxCode: 'INC_8', priceIncludesTax: false } as any, { canEditTax: true, actorId: 'owner-1' })
    expect(repository.update).toHaveBeenCalledWith('p-1', { taxCode: 'INC_8', priceIncludesTax: false }, expect.objectContaining({ actorId: 'owner-1' }))

    await new EditProductUseCase(repository).execute({ pId: 'p-1', taxCode: null, priceIncludesTax: null, ProDescription: null } as any)
    expect(repository.update).toHaveBeenLastCalledWith('p-1', { taxCode: null, priceIncludesTax: null })
  })

  it('maxStock null quita el máximo; minStock se guarda y el inventario no se toca desde aquí', async () => {
    const repository = repoWith({ pId: 'p-1', pName: 'X' } as Product)

    await new EditProductUseCase(repository).execute({ pId: 'p-1', minStock: 3, maxStock: null, manageStock: false, stock: 9 } as any)
    expect(repository.update).toHaveBeenCalledWith('p-1', { minStock: 3, maxStock: null })
  })

  it('H8: taxCode \'\' o blancos = null (vuelve a heredar), no se rechaza', async () => {
    const repository = repoWith({ pId: 'p-1', pName: 'X' } as Product)
    const result = await new EditProductUseCase(repository).execute({ pId: 'p-1', taxCode: '  ' } as any)

    expect(result.success).not.toBe(false)
    expect(repository.update).toHaveBeenCalledWith('p-1', { taxCode: null })
  })

  it('R5.07: itemType BIEN/SERVICIO o null (default por actividad), sin permiso fiscal; otro valor se rechaza', async () => {
    const repository = repoWith({ pId: 'p-1', pName: 'X' } as Product)

    await new EditProductUseCase(repository).execute({ pId: 'p-1', itemType: 'SERVICIO' } as any)
    expect(repository.update).toHaveBeenLastCalledWith('p-1', { itemType: 'SERVICIO' })
    await new EditProductUseCase(repository).execute({ pId: 'p-1', itemType: null } as any)
    expect(repository.update).toHaveBeenLastCalledWith('p-1', { itemType: null })
    repository.update.mockClear()
    const bad = await new EditProductUseCase(repository).execute({ pId: 'p-1', itemType: 'SERVICE' } as any)

    expect(bad).toMatchObject({ success: false, message: 'itemType debe ser BIEN, SERVICIO o null' })
    expect(repository.update).not.toHaveBeenCalled()
  })

  it('rechaza una categoría de impuesto fuera del catálogo sin escribir', async () => {
    const repository = repoWith({ pId: 'p-1', pName: 'X' } as Product)
    const result = await new EditProductUseCase(repository).execute({ pId: 'p-1', taxCode: 'IVA_16' } as any)

    expect(result.success).toBe(false)
    expect(repository.update).not.toHaveBeenCalled()
  })

  describe('R2.07/R2.08: fiscalidad del producto', () => {
    const existing = { pId: 'p-1', pName: 'X', taxCode: 'IVA_19', priceIncludesTax: true } as Product

    it('sin permiso fiscal: FORBIDDEN y no escribe', async () => {
      const repository = repoWith(existing)
      const result = await new EditProductUseCase(repository).execute({ pId: 'p-1', taxCode: 'INC_8' } as any, { canEditTax: false })

      expect(result).toMatchObject({ success: false, code: 'FORBIDDEN' })
      expect(repository.update).not.toHaveBeenCalled()
    })

    it('por defecto se niega el cambio fiscal (sin opciones)', async () => {
      const repository = repoWith(existing)
      const result = await new EditProductUseCase(repository).execute({ pId: 'p-1', priceIncludesTax: false } as any)

      expect(result.code).toBe('FORBIDDEN')
    })

    it('sin permiso fiscal sí edita el nombre aunque reenvíe la misma fiscalidad, sin auditoría', async () => {
      const repository = repoWith(existing)
      const result = await new EditProductUseCase(repository).execute({ pId: 'p-1', pName: 'Nuevo', taxCode: 'IVA_19', priceIncludesTax: true } as any, { canEditTax: false })

      expect(result.success).toBe(true)
      expect(repository.update).toHaveBeenCalledWith('p-1', { pName: 'Nuevo', taxCode: 'IVA_19', priceIncludesTax: true })
    })

    it('con permiso: audita anterior, nuevo, actor y origen EDIT', async () => {
      const repository = repoWith(existing)

      await new EditProductUseCase(repository).execute({ pId: 'p-1', taxCode: null, priceIncludesTax: false } as any, { canEditTax: true, actorId: 'owner-1' })
      expect(repository.update).toHaveBeenCalledWith('p-1', { taxCode: null, priceIncludesTax: false }, {
        actorId: 'owner-1',
        source: 'EDIT',
        changes: [
          { field: 'taxCode', previousValue: 'IVA_19', nextValue: null },
          { field: 'priceIncludesTax', previousValue: 'true', nextValue: 'false' }
        ]
      })
    })
  })
})
