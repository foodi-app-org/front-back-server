import { CategoryProductRepository } from '../../../category_products/domain/repositories/category_products.repository'
import { Product } from '../../domain/entities/products.entity'
import { ProductRepository } from '../../domain/repositories/products.repository'
import { DuplicateBarcodeError } from '../../domain/errors/duplicate-barcode.error'
import { CreateProductTypeUseCase } from './create-products.usecase'

describe('CreateProductTypeUseCase - unicidad de barcode por tienda', () => {
  const productRepo: jest.Mocked<ProductRepository> = {
    create: jest.fn(),
    findCode: jest.fn(),
    findByProBarCode: jest.fn(),
    findAnyByProBarCode: jest.fn(),
    getAll: jest.fn(),
    findById: jest.fn(),
    getAllByCategoryId: jest.fn(),
    update: jest.fn(),
    findByProductAndStore: jest.fn(),
    createAvailableProduct: jest.fn(),
    getAvailableProductsByProduct: jest.fn(),
    syncAvailableProductSchedule: jest.fn(),
    createProductSold: jest.fn(),
    getAllProductSoldByPCodeRef: jest.fn(),
    getLastSkuSequence: jest.fn()
  } as unknown as jest.Mocked<ProductRepository>

  const categoryRepo: jest.Mocked<CategoryProductRepository> = {
    create: jest.fn(),
    getAll: jest.fn(),
    getByName: jest.fn(),
    findById: jest.fn(),
    getCatProductsWithProduct: jest.fn()
  } as unknown as jest.Mocked<CategoryProductRepository>

  const useCase = new CreateProductTypeUseCase(productRepo, categoryRepo)

  beforeEach(() => {
    jest.clearAllMocks()
    productRepo.findById.mockResolvedValue(null)
    productRepo.findCode.mockResolvedValue(null)
    productRepo.getLastSkuSequence.mockResolvedValue(0)
    categoryRepo.getByName.mockResolvedValue(null)
    categoryRepo.findById.mockResolvedValue(null)
  })

  describe('SKU (pCode) {CAT}-{NNNNNN}', () => {
    beforeEach(() => {
      productRepo.findAnyByProBarCode.mockResolvedValue(null)
      productRepo.create.mockImplementation(async (data) => data as Product)
    })

    it('genera el SKU con el prefijo de la categoría y el siguiente consecutivo de la tienda', async () => {
      categoryRepo.findById.mockResolvedValue({ carProId: 'c1', pName: 'Hamburguesas' } as any)
      productRepo.getLastSkuSequence.mockResolvedValue(122)

      await useCase.execute({ pName: 'Doble carne', idStore: 'storeA', carProId: 'c1' } as any)

      expect(productRepo.create).toHaveBeenCalledWith(expect.objectContaining({ pCode: 'HAM-000123' }))
    })

    it('salta números ocupados por SKUs existentes', async () => {
      categoryRepo.findById.mockResolvedValue({ carProId: 'c1', pName: 'Bebidas' } as any)
      productRepo.findCode.mockImplementation(async (code: string) => (code === 'BEB-000001' ? ({} as any) : null))

      await useCase.execute({ pName: 'Agua', idStore: 'storeA', carProId: 'c1' } as any)

      expect(productRepo.create).toHaveBeenCalledWith(expect.objectContaining({ pCode: 'BEB-000002' }))
    })

    it('ProImage: solo vacío o el placeholder; cualquier otro valor se reemplaza por el placeholder', async () => {
      for (const [sent, stored] of [
        ['../../etc/passwd', '/images/placeholder-image.webp'],
        ['img-product-otro-1.webp', '/images/placeholder-image.webp'],
        ['/images/placeholder-image.webp', '/images/placeholder-image.webp']
      ]) {
        productRepo.create.mockClear()
        await useCase.execute({ pName: 'X', idStore: 'storeA', carProId: 'c1', ProImage: sent } as any)
        expect(productRepo.create).toHaveBeenCalledWith(expect.objectContaining({ ProImage: stored }))
      }

      productRepo.create.mockClear()
      await useCase.execute({ pName: 'X', idStore: 'storeA', carProId: 'c1', ProImage: '' } as any)
      expect(productRepo.create.mock.calls[0][0].ProImage || '').toBe('')
    })

    it('respeta el SKU manual (en mayúsculas) si no existe', async () => {
      await useCase.execute({ pName: 'X', idStore: 'storeA', carProId: 'c1', pCode: ' mi-sku-01 ' } as any)

      expect(productRepo.create).toHaveBeenCalledWith(expect.objectContaining({ pCode: 'MI-SKU-01' }))
    })

    it('rechaza un SKU manual duplicado sin crear el producto', async () => {
      productRepo.findCode.mockResolvedValue({} as any)

      const result = await useCase.execute({ pName: 'X', idStore: 'storeA', carProId: 'c1', pCode: 'HAM-000001' } as any)

      expect(result?.success).toBe(false)
      expect(productRepo.create).not.toHaveBeenCalled()
    })
  })

  it('con código provisto: valida duplicado POR TIENDA usando findAnyByProBarCode(idStore)', async () => {
    productRepo.findAnyByProBarCode.mockResolvedValue(null)
    productRepo.create.mockResolvedValue(
      new Product({ pId: 'p1', pName: 'X', ProBarCode: '7700000000007', idStore: 'storeA', carProId: 'c1' })
    )

    await useCase.execute({
      pName: 'X',
      ProBarCode: '7700000000007',
      idStore: 'storeA',
      carProId: 'c1'
    } as any)

    expect(productRepo.findAnyByProBarCode).toHaveBeenCalledWith('7700000000007', 'storeA')
  })

  it('rechaza cuando el código ya existe en la misma tienda', async () => {
    productRepo.findAnyByProBarCode.mockResolvedValue(
      new Product({ pId: 'existing', pName: 'Y', ProBarCode: '7700000000007', idStore: 'storeA' })
    )

    const result = await useCase.execute({
      pName: 'X',
      ProBarCode: '7700000000007',
      idStore: 'storeA',
      carProId: 'c1'
    } as any)

    expect(result?.success).toBe(false)
    expect(result?.message).toMatch(/ya existe un producto con este código de barras/i)
    expect(productRepo.create).not.toHaveBeenCalled()
  })

  it('sin código: autogenera uno único verificando por tienda (findAnyByProBarCode)', async () => {
    productRepo.findAnyByProBarCode.mockResolvedValue(null)
    productRepo.create.mockImplementation(async (data) => new Product(data))

    const result = await useCase.execute({
      pName: 'Sin código',
      idStore: 'storeA',
      carProId: 'c1'
    } as any)

    // Se consultó la unicidad con el idStore de la tienda.
    expect(productRepo.findAnyByProBarCode).toHaveBeenCalled()
    const [, idStoreArg] = productRepo.findAnyByProBarCode.mock.calls[0]
    expect(idStoreArg).toBe('storeA')

    // El producto creado tiene un EAN-13 autogenerado (prefijo 2, 13 dígitos).
    const created = result?.data
    expect(created?.ProBarCode).toMatch(/^2\d{12}$/)
  })

  it('carrera: si el índice único rechaza el insert, responde con mensaje de negocio', async () => {
    productRepo.findAnyByProBarCode.mockResolvedValue(null)
    productRepo.create.mockRejectedValue(new DuplicateBarcodeError())

    const result = await useCase.execute({
      pName: 'Duplicado concurrente',
      idStore: 'storeA',
      carProId: 'c1',
      ProBarCode: '7700000000007'
    } as any)

    expect(result?.success).toBe(false)
    expect(result?.data).toBeNull()
    expect(result?.message).toMatch(/ya existe un producto con este código de barras/i)
  })
})
