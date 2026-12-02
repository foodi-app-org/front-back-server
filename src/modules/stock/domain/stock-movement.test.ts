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
