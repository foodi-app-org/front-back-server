/** @jest-environment node */
const mockTrend = jest.fn()
const mockUnprofitable = jest.fn()

jest.mock('@modules/app_configurations/infrastructure/store-timezone.reader', () => ({
  DEFAULT_STORE_TIMEZONE: 'America/Bogota',
  loadStoreTimezoneSetting: jest.fn(async () => null)
}))
jest.mock('../../../infrastructure/repositories/sequelize.dashboard.repository', () => ({
  SequelizeDashboardCommercialRepository: jest.fn(() => ({ getProductProfitabilityTrend: mockTrend, getUnprofitableProducts: mockUnprofitable }))
}))

import type { GraphQLResolveInfo } from 'graphql'

import type { GraphQLContext } from '../../../../../shared/types/context'
import { dashboardCommercialResolvers } from './dashboard-commercial.resolver'

const context = (finance: string[]): GraphQLContext => ({
  restaurant: 'st-1',
  access: { idStore: 'st-1', isOwner: false, permissions: { dashboard: ['read'], ...(finance.length ? { finance } : {}) } }
} as unknown as GraphQLContext)
const root = {} as GraphQLResolveInfo
const { getProductProfitabilityTrend, getUnprofitableProducts } = dashboardCommercialResolvers.Query

describe('rentabilidad: tendencia por producto y productos no rentables', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockTrend.mockResolvedValue([])
    mockUnprofitable.mockResolvedValue({ total: 0, items: [] })
  })

  it('exigen leer finanzas (el permiso del tablero no basta)', async () => {
    await expect(getProductProfitabilityTrend(root, { productId: 'cafe' }, context([]))).rejects.toThrow()
    await expect(getUnprofitableProducts(root, {}, context([]))).rejects.toThrow()
    expect(mockTrend).not.toHaveBeenCalled()
    expect(mockUnprofitable).not.toHaveBeenCalled()
  })

  it('tendencia: 6 meses civiles por defecto, máximo 12, producto obligatorio', async () => {
    await getProductProfitabilityTrend(root, { productId: 'cafe' }, context(['read']))
    expect(mockTrend).toHaveBeenLastCalledWith('cafe', expect.any(Array))
    expect(mockTrend.mock.calls[0][1]).toHaveLength(6)
    await getProductProfitabilityTrend(root, { productId: 'cafe', months: 99 }, context(['read']))
    expect(mockTrend.mock.calls[1][1]).toHaveLength(12)
    await expect(getProductProfitabilityTrend(root, { productId: ' ' }, context(['read']))).rejects.toThrow('Producto inválido.')
  })

  it('no rentables: últimos 30 días del comercio por defecto y límite acotado', async () => {
    await getUnprofitableProducts(root, { limit: 500 }, context(['read']))
    const [filter, limit] = mockUnprofitable.mock.calls[0] as [{ startAt: string, endAt: string }, number]

    expect(limit).toBe(100)
    expect(Date.parse(filter.endAt) - Date.parse(filter.startAt)).toBe(30 * 86_400_000)
  })
})
