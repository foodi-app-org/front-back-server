import { describeStockMovement } from './stock-movement'

const row = (type: string, delta: number, meta: unknown = null) => ({ id: 'm1', type, delta, meta, createdAt: new Date('2026-11-30T10:00:00Z') })

describe('describeStockMovement', () => {
  it('traduce los tipos técnicos del kardex', () => {
    expect(describeStockMovement(row('RESTOCK', 5))).toMatchObject({ kind: 'ENTRY', label: 'Entrada de inventario', delta: 5, createdAt: '2026-11-30T10:00:00.000Z' })
    expect(describeStockMovement(row('RESTOCK', 2, JSON.stringify({ reason: 'SALE_REFUND' })))).toMatchObject({ kind: 'REFUND', label: 'Devolución' })
    expect(describeStockMovement(row('DECREMENT', -3, { requested: 3 }))).toMatchObject({ kind: 'SALE', label: 'Venta', delta: -3 })
    expect(describeStockMovement(row('ADJUST', -4, { reason: 'Conteo físico' }))).toMatchObject({ kind: 'ADJUST', reason: 'Conteo físico' })
    expect(describeStockMovement(row('ADJUST', 0, { reason: 'manage-stock-enabled' }))).toMatchObject({ reason: 'Control de inventario activado' })
  })

  it('omite las filas sin movimiento (producto sin control de stock) y tolera meta corrupta', () => {
    expect(describeStockMovement(row('DECREMENT', 0, { bypassed: true }))).toBeNull()
    expect(describeStockMovement(row('RESTOCK', 1, '{no-json'))).toMatchObject({ kind: 'ENTRY' })
  })
})

import { aggregateMovementsByMonth } from './stock-movement'

describe('aggregateMovementsByMonth', () => {
  const m = (kind: 'ENTRY' | 'SALE' | 'REFUND' | 'ADJUST', delta: number, createdAt: string) => ({ id: createdAt + kind, kind, label: kind, delta, reason: null, createdAt })

  it('agrupa por mes de la zona del negocio y conserva el signo en ajustes y neto', () => {
    const months = aggregateMovementsByMonth([
      m('ENTRY', 20, '2026-12-07 21:50:00.000 +00:00'),
      m('SALE', -3, '2026-12-07T21:55:00.000Z'),
      m('REFUND', 3, '2026-12-07T22:28:00.000Z'),
      m('ADJUST', -13, '2026-12-07T21:44:00.000Z'),
      m('ENTRY', 5, '2027-01-01T02:00:00.000Z'), // 31 dic 2026 en Bogotá
      m('ENTRY', 9, '2025-12-31T12:00:00.000Z') // otro año
    ], 2026, 'America/Bogota')
    expect(months).toHaveLength(12)
    expect(months[11]).toEqual({ month: 12, entries: 25, sales: 3, refunds: 3, adjustments: -13, net: 12 })
    expect(months[0].net).toBe(0)
  })
})
