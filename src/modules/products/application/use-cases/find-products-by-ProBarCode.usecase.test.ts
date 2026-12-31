import { Product } from '../../domain/entities/products.entity'
import { ProductRepository } from '../../domain/repositories/products.repository'
import { generateEAN13Barcode } from '../../domain/services/barcode.service'
import {
  FindByBarcodeStatus,
  FindProductByBarcodeUseCase
} from './find-products-by-ProBarCode.usecase'

describe('FindProductByBarcodeUseCase', () => {
  const mockRepo: jest.Mocked<ProductRepository> = {
    create: jest.fn(),
    findCode: jest.fn(),
    findByProBarCode: jest.fn(),
    findAnyByProBarCode: jest.fn(),
    getAll: jest.fn(),
    findById: jest.fn(),
    getAllByCategoryId: jest.fn(),
    update: jest.fn(),
    findByProductAndStore: jest.fn(),
    registerAvailableDays: jest.fn(),
    getAvailableProductsByProduct: jest.fn(),
    syncAvailableProductSchedule: jest.fn(),
    createProductSold: jest.fn(),
    getAllProductSoldByPCodeRef: jest.fn()
  } as unknown as jest.Mocked<ProductRepository>
  const useCase = new FindProductByBarcodeUseCase(mockRepo)

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('devuelve INVALID y NO consulta la BD cuando el código es inválido', async () => {
    const result = await useCase.execute('   ')

    expect(result.status).toBe(FindByBarcodeStatus.INVALID)
    expect(result.success).toBe(false)
    expect(result.data).toBeNull()
    expect(mockRepo.findByProBarCode).not.toHaveBeenCalled()
  })

  it('devuelve NOT_FOUND cuando el código es válido pero no existe el producto', async () => {
    const code = generateEAN13Barcode()

    mockRepo.findByProBarCode.mockResolvedValueOnce(null)

    const result = await useCase.execute(code)

    expect(mockRepo.findByProBarCode).toHaveBeenCalledWith(code)
    expect(result.status).toBe(FindByBarcodeStatus.NOT_FOUND)
    expect(result.success).toBe(false)
    expect(result.barcode).toBe(code)
    expect(result.data).toBeNull()
  })

  it('devuelve FOUND con el producto cuando existe', async () => {
    const code = generateEAN13Barcode()
    const product = new Product({ pId: 'p1', pName: 'Coca-Cola', ProBarCode: code })

    mockRepo.findByProBarCode.mockResolvedValueOnce(product)

    const result = await useCase.execute(code)

    expect(result.status).toBe(FindByBarcodeStatus.FOUND)
    expect(result.success).toBe(true)
    expect(result.data?.pId).toBe('p1')
    expect(result.data?.ProBarCode).toBe(code)
  })

  it('normaliza el código (trim) antes de consultar', async () => {
    const code = generateEAN13Barcode()

    mockRepo.findByProBarCode.mockResolvedValueOnce(null)

    await useCase.execute(`  ${code}\n`)

    expect(mockRepo.findByProBarCode).toHaveBeenCalledWith(code)
  })

  describe('equivalencia GS1 UPC-A / EAN-13', () => {
    const stored = { pId: 'p-1', pName: 'Importado', ProBarCode: '012345678905' }

    it('encuentra un producto guardado como UPC-A cuando llega como EAN-13 con cero inicial', async () => {
      mockRepo.findByProBarCode.mockImplementation(async (code: string) => (code === '012345678905' ? stored as never : null))
      const result = await useCase.execute('0012345678905')

      expect(result.status).toBe(FindByBarcodeStatus.FOUND)
      expect(mockRepo.findByProBarCode.mock.calls.map(call => call[0])).toEqual(['0012345678905', '012345678905'])
      expect(result.barcode).toBe('0012345678905')
    })

    it('encuentra un producto guardado como EAN-13 con cero inicial cuando llega como UPC-A', async () => {
      mockRepo.findByProBarCode.mockImplementation(async (code: string) => (code === '0012345678905' ? stored as never : null))
      const result = await useCase.execute('012345678905')

      expect(result.status).toBe(FindByBarcodeStatus.FOUND)
    })

    it('la coincidencia exacta gana y no consulta la equivalente', async () => {
      mockRepo.findByProBarCode.mockResolvedValue(stored as never)
      await useCase.execute('012345678905')
      expect(mockRepo.findByProBarCode).toHaveBeenCalledTimes(1)
    })

    it('no aplica a códigos internos, EAN-13 sin cero inicial, checksum inválido ni alfanuméricos', async () => {
      mockRepo.findByProBarCode.mockResolvedValue(null)
      for (const code of ['7707382603685', '000123', '012345678900', 'PRD-0001', '00123457']) {
        mockRepo.findByProBarCode.mockClear()
        const result = await useCase.execute(code)

        expect(result.status).toBe(FindByBarcodeStatus.NOT_FOUND)
        expect(mockRepo.findByProBarCode).toHaveBeenCalledTimes(1)
      }
    })
  })
})
