/**
 * @jest-environment node
 */
import { IProductExtraRepo } from '../../domain/repositories/product-optional-extra.repository'
import { UpdateProductOptionalUseCase } from './update-product-extra.usecase'

const buildRepository = (existing: Record<string, unknown> | null) => ({
  findById: jest.fn().mockResolvedValue(existing),
  update: jest.fn().mockResolvedValue({ ...existing })
}) as unknown as jest.Mocked<IProductExtraRepo>
const base = { exPid: 'ex-1', extraName: 'Queso', extraPrice: 2000 }

describe('UpdateProductOptionalUseCase · stock', () => {
  it('rejects lowering the stock of a stock-controlled complement', async () => {
    const repository = buildRepository({ exPid: 'ex-1', manageStock: true, stock: 5 })
    const result = await new UpdateProductOptionalUseCase(repository).execute({ ...base, manageStock: true, stock: 3 })

    expect(result?.success).toBe(false)
    expect(result?.message).toMatch(/venta o un ajuste de inventario/)
    expect(repository.update).not.toHaveBeenCalled()
  })

  it('rejects lowering the stock by exactly one unit (5 -> 4)', async () => {
    const repository = buildRepository({ exPid: 'ex-1', manageStock: true, stock: 5 })
    const result = await new UpdateProductOptionalUseCase(repository).execute({ ...base, manageStock: true, stock: 4 })

    expect(result?.success).toBe(false)
    expect(repository.update).not.toHaveBeenCalled()
  })

  it('accepts raising the stock (reported as a stock change for the kardex)', async () => {
    const repository = buildRepository({ exPid: 'ex-1', manageStock: true, stock: 5 })
    const result = await new UpdateProductOptionalUseCase(repository).execute({ ...base, manageStock: true, stock: 8 }) as any

    expect(result?.success).toBe(true)
    expect(result.stockChange).toMatchObject({ previousStock: 5, targetStock: 8, manageStock: true })
    // The stock column is never written by the edit itself (the inventory service does it).
    expect(repository.update.mock.calls[0][1]).not.toHaveProperty('stock')
  })

  it('accepts keeping the same stock and editing name/price', async () => {
    const repository = buildRepository({ exPid: 'ex-1', manageStock: true, stock: 5 })

    expect((await new UpdateProductOptionalUseCase(repository).execute({ ...base, manageStock: true, stock: 5 }))?.success).toBe(true)
  })

  it('turning stock control on accepts a target at or above the stored stock', async () => {
    for (const stock of [9, 12]) {
      const repository = buildRepository({ exPid: 'ex-1', manageStock: false, stock: 9 })

      expect((await new UpdateProductOptionalUseCase(repository).execute({ ...base, manageStock: true, stock }))?.success).toBe(true)
    }
  })

  it('turning stock control on rejects a target below the stored stock (names the current stock)', async () => {
    const repository = buildRepository({ exPid: 'ex-1', manageStock: false, stock: 10 })
    const result = await new UpdateProductOptionalUseCase(repository).execute({ ...base, manageStock: true, stock: 3 })

    expect(result?.success).toBe(false)
    expect(result?.message).toMatch(/de 10 a 3/)
    expect(repository.update).not.toHaveBeenCalled()
  })
})
