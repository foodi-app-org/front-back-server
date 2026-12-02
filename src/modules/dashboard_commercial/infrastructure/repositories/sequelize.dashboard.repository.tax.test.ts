/** @jest-environment node */
const queries: string[] = []
jest.mock('@shared/infrastructure/db/sequelize/orm/models', () => ({
  models: { Product: { sequelize: { query: jest.fn(async (sql: string) => { queries.push(sql); return [] }) } } }
}))

import { SequelizeDashboardCommercialRepository } from './sequelize.dashboard.repository'

/**
 * R3/H10: el reparto por producto/categoría usa el neto de MERCANCÍA. Venta: netTotal 11.900 con
 * taxAddedTotal 1.900 (IVA excluido) y bruto 10.000 → ratio (11.900 − 1.900) / 10.000 = 1 → 10.000.
 * Sin restar, el reparto se ataría a lo cobrado con impuesto. El SQL no es portable a SQLite sin el
 * esquema completo del tenant, así que se afirma sobre la consulta generada.
 */
describe('SequelizeDashboardCommercialRepository: neto de mercancía sin impuesto excluido', () => {
  const filter = { startAt: '2026-11-01T00:00:00.000Z', endAt: '2026-12-01T00:00:00.000Z', timezone: 'America/Bogota' }
  const MERCH_NET = /o\."netTotal"\s*-\s*COALESCE\(o\."taxAddedTotal",\s*0\)\s+AS\s+"netTotal"/

  beforeEach(() => { queries.length = 0 })

  it.each([
    ['getSalesByCategory'],
    ['getTopProducts']
  ] as const)('%s resta taxAddedTotal en orders_in_range', async method => {
    await new SequelizeDashboardCommercialRepository('store_x')[method](filter as never).catch(() => undefined)
    const sql = queries.find(q => q.includes('orders_in_range'))
    expect(sql).toBeDefined()
    expect(sql).toMatch(MERCH_NET)
    expect(sql).not.toMatch(/o\."netTotal"\s+AS\s+"netTotal"/)
  })
})
