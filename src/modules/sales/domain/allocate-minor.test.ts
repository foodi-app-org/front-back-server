import { allocateMinor } from './allocate-minor'

const sum = (values: bigint[]): bigint => values.reduce((a, b) => a + b, 0n)

describe('allocateMinor', () => {
  it('reparte exacto y da el residuo a la mayor fracción', () => {
    // 1000 entre 1:1:1 → 333,33 c/u; sobra 1, va al primero (empate por índice).
    expect(allocateMinor(1000n, [1n, 1n, 1n])).toEqual([334n, 333n, 333n])
    // 100 entre 2:1 → 66,67 / 33,33: el residuo va a la mayor fracción (índice 0).
    expect(allocateMinor(100n, [2n, 1n])).toEqual([67n, 33n])
  })

  it('sin descuento devuelve los pesos tal cual', () => {
    expect(allocateMinor(4500n, [1500n, 3000n])).toEqual([1500n, 3000n])
  })

  it('suma siempre el total en casos aleatorios', () => {
    let seed = 7
    const next = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648

 return seed }

    for (let n = 0; n < 500; n++) {
      const weights = Array.from({ length: 1 + (next() % 6) }, () => BigInt(next() % 1_000_000))

      if (sum(weights) === 0n) continue
      const total = BigInt(next() % 5_000_000)
      const shares = allocateMinor(total, weights)

      expect(sum(shares)).toBe(total)
      shares.forEach((share, i) => {
        const exact = Number(total) * Number(weights[i]) / Number(sum(weights))

        expect(Math.abs(Number(share) - exact)).toBeLessThan(1)
      })
    }
  })

  it('acepta pesos negativos y total cero', () => {
    expect(sum(allocateMinor(1000n, [1500n, -500n]))).toBe(1000n)
    expect(allocateMinor(0n, [3n, 7n])).toEqual([0n, 0n])
  })

  it('rechaza pesos que no suman positivo', () => {
    expect(() => allocateMinor(10n, [0n, 0n])).toThrow(RangeError)
  })
})
