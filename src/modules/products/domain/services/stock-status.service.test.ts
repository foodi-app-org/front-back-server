import {
 effectiveLowStockMin, parseLowStockThreshold, resolveStockStatus
} from './stock-status.service'

describe('stock-status.service', () => {
  it('sin control de stock: UNMANAGED', () => {
    expect(resolveStockStatus({ manageStock: false, stock: 0 }, 10)).toBe('UNMANAGED')
  })

  it('0 o menos: OUT_OF_STOCK', () => {
    expect(resolveStockStatus({ manageStock: true, stock: 0 }, 10)).toBe('OUT_OF_STOCK')
    expect(resolveStockStatus({ manageStock: true, stock: -2 }, 10)).toBe('OUT_OF_STOCK')
  })

  it('sin mínimo propio usa el umbral de la tienda (<=)', () => {
    expect(resolveStockStatus({ manageStock: true, stock: 10, minStock: 0 }, 10)).toBe('LOW_STOCK')
    expect(resolveStockStatus({ manageStock: true, stock: 11, minStock: null }, 10)).toBe('AVAILABLE')
  })

  it('el mínimo propio del producto tiene prioridad sobre el umbral', () => {
    expect(resolveStockStatus({ manageStock: true, stock: 8, minStock: 3 }, 10)).toBe('AVAILABLE')
    expect(resolveStockStatus({ manageStock: true, stock: 3, minStock: 3 }, 10)).toBe('LOW_STOCK')
    expect(effectiveLowStockMin(3, 10)).toBe(3)
    expect(effectiveLowStockMin(0, 10)).toBe(10)
  })

  it('por encima del máximo: OVERSTOCK', () => {
    expect(resolveStockStatus({ manageStock: true, stock: 120, maxStock: 100 }, 10)).toBe('OVERSTOCK')
  })

  it('normaliza el valor guardado del umbral', () => {
    expect(parseLowStockThreshold('12')).toBe(12)
    expect(parseLowStockThreshold(-4)).toBe(0)
    expect(parseLowStockThreshold(99999)).toBe(10000)
    expect(parseLowStockThreshold('x')).toBeNull()
  })
})
