import {
 aggregateRequirements, availability, firstShortfall, shortfallMessage
} from './inventory-reservation'

describe('inventory reservation rules', () => {
  it('disponible = físico − comprometido; déficit si se comprometió de más', () => {
    expect(availability(12, 7, true)).toEqual({ onHand: 12, reserved: 7, available: 5, shortage: 0, managed: true })
    expect(availability(4, 7, true)).toMatchObject({ available: 0, shortage: 3 })
    // Not managed: never limited.
    expect(availability(0, 3, false)).toMatchObject({ available: 0, managed: false })
  })

  it('agrupa por unidad (producto repetido y extra compartido) en orden determinista', () => {
    expect(aggregateRequirements([
      { pId: 'b', quantity: 2, extras: [{ exPid: 'cheese', quantity: 1 }] },
      { pId: 'a', quantity: 1, extras: [{ exPid: 'cheese', quantity: 2 }] },
      { pId: 'b', quantity: 3 }
    ])).toEqual([
      // Global lock order: products first, then extras (same order as the sale).
      { unitType: 'PRODUCT', unitId: 'a', quantity: 1 },
      { unitType: 'PRODUCT', unitId: 'b', quantity: 5 },
      { unitType: 'EXTRA', unitId: 'cheese', quantity: 3 }
    ])
  })

  it('stock 12, comprometido 7: 5 pasa, 6 no; sin control de stock siempre pasa', () => {
    const stock = new Map([['PRODUCT:p', { onHand: 12, managed: true, name: 'Combo' }], ['PRODUCT:free', { onHand: 0, managed: false, name: 'Café' }]])
    const reserved = new Map([['PRODUCT:p', 7]])

    expect(firstShortfall([{ unitType: 'PRODUCT', unitId: 'p', quantity: 5 }], stock, reserved)).toBeNull()
    expect(firstShortfall([{ unitType: 'PRODUCT', unitId: 'p', quantity: 6 }], stock, reserved)).toMatchObject({ requested: 6, available: 5, reserved: 7, onHand: 12 })
    expect(firstShortfall([{ unitType: 'PRODUCT', unitId: 'free', quantity: 99 }], stock, reserved)).toBeNull()
  })

  it('mensaje claro para el usuario', () => {
    expect(shortfallMessage({ available: 5, reserved: 7, name: 'Combo' })).toBe('Solo hay 5 unidades disponibles de Combo. Otras 7 están comprometidas en pedidos activos.')
    expect(shortfallMessage({ available: 5, reserved: 7, blocked: 3, name: 'Combo' })).toBe('Solo hay 5 unidades disponibles de Combo. Otras 4 están comprometidas en pedidos activos. Hay 3 apartadas por daño o vencimiento.')
    expect(shortfallMessage({ available: 5, reserved: 1, blocked: 1, name: 'Combo' })).toBe('Solo hay 5 unidades disponibles de Combo. Hay 1 apartada por daño o vencimiento.')
    expect(shortfallMessage({ available: 0, reserved: 0, name: 'Combo' })).toBe('Combo no tiene unidades disponibles.')
  })

  // Property: for any onHand/reserved, available + min(reserved, onHand) = onHand and available, shortage ≥ 0.
  it('invariantes para cualquier combinación', () => {
    for (let onHand = 0; onHand <= 30; onHand++) {
      for (let reserved = 0; reserved <= 30; reserved++) {
        const state = availability(onHand, reserved, true)

        expect(state.available).toBeGreaterThanOrEqual(0)
        expect(state.shortage).toBeGreaterThanOrEqual(0)
        expect(state.available + Math.min(reserved, onHand)).toBe(onHand)
        expect(state.available === 0 || state.shortage === 0).toBe(true)
      }
    }
  })
})
