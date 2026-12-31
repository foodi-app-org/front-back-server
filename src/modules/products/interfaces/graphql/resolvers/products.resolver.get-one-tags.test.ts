/** @jest-environment node */
import type { GraphQLContext } from '@shared/types/context'

const execute = jest.fn()

jest.mock('../../../../tags/main/factories/store-services.factory', () => ({
  TagsServicesTenantFactory: jest.fn(() => ({ getOne: { execute: (...args: unknown[]) => execute(...args) } }))
}))

import { productResolvers } from './products.resolver'

const { getOneTags } = productResolvers.ProductFood
const context = { restaurant: 'store-1' } as unknown as GraphQLContext

describe('ProductFood.getOneTags', () => {
  beforeEach(() => { execute.mockReset(); execute.mockResolvedValue({ tgId: 't1', nameTag: 'Desde BD' }) })

  it('respeta el tag pre-resuelto en lote sin consultar', async () => {
    const tag = { tgId: 't1', nameTag: 'Picante' }

    await expect(getOneTags({ tgId: 't1', getOneTags: tag }, undefined, context)).resolves.toBe(tag)
    expect(execute).not.toHaveBeenCalled()
  })

  it('getOneTags: null (placeholder de otros padres) no oculta el tag del producto', async () => {
    await expect(getOneTags({ tgId: 't1', getOneTags: null }, undefined, context)).resolves.toEqual({ tgId: 't1', nameTag: 'Desde BD' })
    expect(execute).toHaveBeenCalledWith({ idStore: 'store-1', tgId: 't1' })
  })

  it('sin tgId → null', async () => {
    await expect(getOneTags({ tgId: null }, undefined, context)).resolves.toBeNull()
  })
})
