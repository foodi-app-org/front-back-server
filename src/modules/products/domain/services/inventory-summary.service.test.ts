import {
 applyReservations, type InventorySummary,parseInventoryStatusFilter, reservedMatching, resolveSellableStatus, toInventorySummary
} from './inventory-summary.service'
import { resolveStockStatus } from './stock-status.service'

const empty: InventorySummary = { total: 0, managed: 0, unmanaged: 0, available: 0, lowStock: 0, outOfStock: 0, overStock: 0, stockValue: 0 }

describe('inventory-summary.service', () => {
  it('sin reservas coincide con la regla física (resolveStockStatus)', () => {
    const cases = [
      { manageStock: false, stock: 0 }, { manageStock: true, stock: 0 }, { manageStock: true, stock: -3 },
      { manageStock: true, stock: 3, minStock: 0 }, { manageStock: true, stock: 5, minStock: 0 }, { manageStock: true, stock: 6, minStock: 0 },
      { manageStock: true, stock: 9, minStock: 10 }, { manageStock: true, stock: 200, maxStock: 100 }, { manageStock: true, stock: 100, maxStock: 100 },
      { manageStock: true, stock: 3, maxStock: 2 }, { manageStock: true, stock: 7, maxStock: null }, { manageStock: true, stock: null }
    ]

    for (const item of cases) expect(resolveSellableStatus(item, 0, 5)).toBe(resolveStockStatus(item, 5))
  })

  it('mide lo vendible (físico − reservado) y el sobre-stock contra lo físico', () => {
    expect(resolveSellableStatus({ manageStock: true, stock: 10 }, 10, 5)).toBe('OUT_OF_STOCK')
    expect(resolveSellableStatus({ manageStock: true, stock: 10 }, 12, 5)).toBe('OUT_OF_STOCK')
    expect(resolveSellableStatus({ manageStock: true, stock: 10 }, 6, 5)).toBe('LOW_STOCK')
    expect(resolveSellableStatus({ manageStock: true, stock: 200, maxStock: 100 }, 150, 5)).toBe('OVERSTOCK')
    expect(resolveSellableStatus({ manageStock: false, stock: 0 }, 4, 5)).toBe('UNMANAGED')
  })

  it('applyReservations mueve solo las filas cuyo estado cambia', () => {
    const physical = { ...empty, total: 3, managed: 3, available: 3 }
    const rows = [
      { pId: 'a', manageStock: true, stock: 10 },
      { pId: 'b', manageStock: true, stock: 10 },
      { pId: 'c', manageStock: true, stock: 100 }
    ]
    const reserved = new Map([['a', 10], ['b', 6], ['c', 1]])

    expect(applyReservations(physical, rows, reserved, 5)).toEqual({ ...physical, available: 1, outOfStock: 1, lowStock: 1 })
  })

  it('reservedMatching devuelve los reservados con ese estado vendible', () => {
    const rows = [{ pId: 'a', manageStock: true, stock: 10 }, { pId: 'b', manageStock: false, stock: 0 }]
    const reserved = new Map([['a', 10], ['b', 1]])

    expect(reservedMatching('OUT_OF_STOCK', rows, reserved, 5)).toEqual(['a'])
    expect(reservedMatching('MANAGED', rows, reserved, 5)).toEqual(['a'])
    expect(reservedMatching('AVAILABLE', rows, reserved, 5)).toEqual([])
  })

  it('normaliza la fila agregada y el filtro', () => {
    expect(toInventorySummary({ total: '4', managed: 3, stockValue: '1234.5' })).toMatchObject({ total: 4, managed: 3, unmanaged: 0, stockValue: 1234.5 })
    expect(toInventorySummary(undefined)).toEqual(empty)
    expect(parseInventoryStatusFilter('LOW_STOCK')).toBe('LOW_STOCK')
    expect(parseInventoryStatusFilter('x')).toBeUndefined()
    expect(parseInventoryStatusFilter(null)).toBeUndefined()
  })
})
