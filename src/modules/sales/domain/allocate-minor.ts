/**
 * Splits `total` minor units among `weights` in proportion, exactly: the shares always add up to
 * `total` (largest remainder). Each share is floor(total * w / Σw); the units left over go one by
 * one to the largest fractional remainders, ties to the lower index, so the result is deterministic.
 * Requires Σw > 0. Weights of any sign are accepted: each floor loses less than one unit, so the
 * leftover is always between 0 and the number of weights.
 */
export function allocateMinor (total: bigint, weights: readonly bigint[]): bigint[] {
  const sum = weights.reduce((acc, w) => acc + w, 0n)

  if (sum <= 0n) throw new RangeError('allocateMinor: la suma de pesos debe ser positiva')
  const floorDiv = (a: bigint, b: bigint): bigint => {
    const q = a / b

    return (a % b !== 0n && (a < 0n) !== (b < 0n)) ? q - 1n : q
  }
  const shares = weights.map(w => floorDiv(total * w, sum))
  const left = Number(total - shares.reduce((acc, s) => acc + s, 0n))

  if (left > 0) {
    const order = weights
      .map((w, index) => ({ index, remainder: total * w - shares[index] * sum }))
      .sort((a, b) => (a.remainder === b.remainder ? a.index - b.index : (a.remainder > b.remainder ? -1 : 1)))

    for (let k = 0; k < left; k++) shares[order[k].index] += 1n
  }

  return shares
}
