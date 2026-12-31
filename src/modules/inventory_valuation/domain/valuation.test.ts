import {
 averageCost, divHalfUp, issue, type LayerState, receive
} from './valuation'

describe('valoración por promedio ponderado móvil', () => {
  it('escenario C: 10 u a 100 + 10 u a 200 → 20 u / 3.000; salen 5 → costo 750, quedan 15 / 2.250', () => {
    let state = receive({ qtyOnHand: 0, valueMinor: 0n }, 10, 1_000_00n)

    state = receive(state, 10, 2_000_00n)
    expect(state).toEqual({ qtyOnHand: 20, valueMinor: 3_000_00n })
    expect(averageCost(state)).toBe(150_00n)
    const out = issue(state, 5)

    expect(out.costMinor).toBe(750_00n)
    expect(out.next).toEqual({ qtyOnHand: 15, valueMinor: 2_250_00n })
  })

  it('escenario M: tras entrar 5 u a 250 → 20 u / 3.500; el valor exacto se conserva', () => {
    const state = receive({ qtyOnHand: 15, valueMinor: 2_250_00n }, 5, 1_250_00n)

    expect(state).toEqual({ qtyOnHand: 20, valueMinor: 3_500_00n })
  })

  it('redondeo half-up por salida; la última salida agota el residuo exacto', () => {
    let state: LayerState = { qtyOnHand: 3, valueMinor: 100n }
    const first = issue(state, 1)

    expect(first.costMinor).toBe(33n)
    state = first.next
    const rest = issue(state, 2)

    expect(rest.costMinor).toBe(67n)
    expect(rest.next).toEqual({ qtyOnHand: 0, valueMinor: 0n })
    expect(divHalfUp(5n, 2n)).toBe(3n)
  })

  it('sin costo conocido: no se recibe sin apertura y la salida no inventa costo; no se sale por debajo de cero', () => {
    expect(() => receive({ qtyOnHand: 4, valueMinor: null }, 1, 10n)).toThrow(expect.objectContaining({ code: 'VALUATION_OPENING_REQUIRED' }))
    expect(issue({ qtyOnHand: 4, valueMinor: null }, 1)).toEqual({ next: { qtyOnHand: 3, valueMinor: null }, costMinor: null })
    expect(() => issue({ qtyOnHand: 1, valueMinor: 10n }, 2)).toThrow(expect.objectContaining({ code: 'VALUATION_INSUFFICIENT' }))
  })
})
