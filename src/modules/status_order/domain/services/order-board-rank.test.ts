import {
 BOARD_RANK_MAX_SHIFT, BOARD_RANK_SCALE, rankBetween, rankKeyOf, shiftBelow
} from './order-board-rank'

describe('order-board-rank', () => {
  it('sin posición manual la clave es la fecha: los pedidos nuevos quedan arriba', () => {
    expect(rankKeyOf({ createdAtMs: 2000, boardRank: null })).toBeGreaterThan(rankKeyOf({ createdAtMs: 1000, boardRank: null }))
    expect(rankKeyOf({ createdAtMs: 1000, boardRank: 7 })).toBe(7)
  })

  it('entre dos vecinos toma un entero estrictamente entre ellos', () => {
    const key = rankBetween(10_000, 4_000) as number

    expect(key).toBeLessThan(10_000)
    expect(key).toBeGreaterThan(4_000)
    expect(Number.isInteger(key)).toBe(true)
  })

  it('el punto medio es exacto con claves cuya suma pasa 2^53 (fechas posteriores a ~2112)', () => {
    const below = 9_000_000_000_000_000

    expect(below + below + 3).toBeGreaterThan(Number.MAX_SAFE_INTEGER)
    expect(rankBetween(below + 3, below)).toBe(below + 1)
  })

  it('arriba queda 1 ms por encima del primero; abajo, 1 ms por debajo del último; sin vecinos vuelve a la fecha', () => {
    expect(rankBetween(null, 5_000)).toBe(5_000 + BOARD_RANK_SCALE)
    expect(rankBetween(5_000, null)).toBe(5_000 - BOARD_RANK_SCALE)
    expect(rankBetween(null, null)).toBeNull()
  })

  it('sin hueco entre los vecinos pide renumerar', () => {
    expect(rankBetween(5_001, 5_000)).toBeUndefined()
    expect(rankBetween(5_000, 5_000)).toBeUndefined()
  })

  it('al renumerar empuja hacia abajo solo lo necesario y conserva el orden', () => {
    const chain = [
      { saleId: 'b', createdAtMs: 0, boardRank: 9_999 },
      { saleId: 'c', createdAtMs: 0, boardRank: 9_500 },
      { saleId: 'd', createdAtMs: 0, boardRank: 1_000 }
    ]
    const result = shiftBelow(10_000, chain)!

    expect(result.key).toBe(10_000 - BOARD_RANK_SCALE)
    expect(result.shifted).toEqual([
      { saleId: 'b', boardRank: 8_000 },
      { saleId: 'c', boardRank: 7_000 }
    ])
    const keys = [result.key, ...result.shifted.map(s => s.boardRank), 1_000]

    expect([...keys].sort((x, y) => y - x)).toEqual(keys)
  })

  it('una cadena completa sin espacio no se asienta (el llamador pide actualizar)', () => {
    const chain = Array.from({ length: BOARD_RANK_MAX_SHIFT }, (_, i) => ({ saleId: String(i), createdAtMs: 0, boardRank: 10_000 - i }))

    expect(shiftBelow(10_000, chain)).toBeNull()
  })
})
