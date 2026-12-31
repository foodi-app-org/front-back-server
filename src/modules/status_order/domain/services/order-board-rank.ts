/**
 * Manual order inside a board column («Orden manual»).
 *
 * Every sale has an order key: its `boardRank` when a person placed it, otherwise
 * `createdAtMs * BOARD_RANK_SCALE` (so a new order still enters on top). The column reads by key
 * DESC, then createdAt DESC and saleId DESC (ties). Placing a card between two neighbours takes a key
 * strictly between theirs; at the top, just above the first one (BOARD_RANK_SCALE = 1 ms), so orders
 * created afterwards keep entering above it. Integers (not floats): keys stay < 2^53 (exact in JS)
 * until year 2255 because no operation adds two keys (midpoint as below + (above - below) / 2), and
 * they fit BIGINT on both dialects. Equal keys are allowed: ties resolve by createdAt, then saleId.
 */
export const BOARD_RANK_SCALE = 1000
/** Most sales one placement may renumber when the gap between its neighbours ran out. */
export const BOARD_RANK_MAX_SHIFT = 500

export interface RankedSale { saleId: string, createdAtMs: number, boardRank: number | null }

export const rankKeyOf = (sale: Pick<RankedSale, 'createdAtMs' | 'boardRank'>): number =>
  sale.boardRank ?? sale.createdAtMs * BOARD_RANK_SCALE

/**
 * Key for a card placed between `above` (key of the card shown above it) and `below` (the one under
 * it). Null when neither is given (the card goes back to date order); undefined when there is no
 * integer left between them (the caller renumbers with `shiftBelow`).
 */
export function rankBetween (above: number | null, below: number | null): number | null | undefined {
  if (above === null && below === null) return null
  if (above === null) return (below as number) + BOARD_RANK_SCALE
  if (below === null) return above - BOARD_RANK_SCALE
  if (above - below < 2) return undefined

  // Not (above + below) / 2: the sum would pass 2^53 (inexact) long before the keys do.
  return below + Math.floor((above - below) / 2)
}

/**
 * Gap ran out: the card takes `above - BOARD_RANK_SCALE` and the sales under it (`chain`, in column
 * order from the old `below` down) are pushed down only as far as needed to keep BOARD_RANK_SCALE
 * between neighbours; it stops at the first one that already has room. Returns the moved card's key
 * and the new keys of the sales it had to push, or null if the chain was not long enough to settle.
 */
export function shiftBelow (above: number, chain: readonly RankedSale[]): { key: number, shifted: Array<{ saleId: string, boardRank: number }> } | null {
  const key = above - BOARD_RANK_SCALE
  const shifted: Array<{ saleId: string, boardRank: number }> = []
  let previous = key

  for (const sale of chain) {
    const room = previous - BOARD_RANK_SCALE

    if (rankKeyOf(sale) <= room) return { key, shifted }
    shifted.push({ saleId: sale.saleId, boardRank: room })
    previous = room
  }

  return chain.length < BOARD_RANK_MAX_SHIFT ? { key, shifted } : null
}
