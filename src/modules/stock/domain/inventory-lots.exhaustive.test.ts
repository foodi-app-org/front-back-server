import {
 type LotState, type LotTake, planLotExit, planLotReturn
} from './inventory-lots'

/**
 * Recorre TODOS los estados alcanzables con dos lotes, dos ventas y cantidades pequeñas, usando las reglas reales.
 * Las operaciones son atómicas porque en el servidor cada una corre con la unidad bloqueada en su transacción; la
 * concurrencia real y los fallos a mitad se cubren en `inventory-lots.integration.test.ts`. No es un modelo TLA+.
 */
interface State { stock: number, lots: LotState[], sold: Array<Array<{ lotId: string, qty: number }>> }

const MAX = 3
const LOTS = ['a', 'b']
const SALES = [0, 1]
const free = (state: State): number => state.lots.reduce((sum, lot) => sum + lot.qtyOnHand - lot.blockedQty, 0)
const taken = (state: State, takes: LotTake[], qty: number): State => ({
  ...state, stock: state.stock - qty,
  lots: state.lots.map(lot => { const take = takes.find(item => item.lotId === lot.id)

 return take ? { ...lot, qtyOnHand: lot.qtyOnHand - take.qty, blockedQty: lot.blockedQty - take.blocked } : lot })
})
const next = (state: State): State[] => {
  const states: State[] = []

  for (const id of LOTS) {
    const lot = state.lots.find(item => item.id === id)!

    if (lot.qtyOnHand < MAX) states.push({ ...state, stock: state.stock + 1, lots: state.lots.map(item => item.id === id ? { ...item, qtyOnHand: item.qtyOnHand + 1 } : item) })
    for (let blocked = 0; blocked <= lot.qtyOnHand; blocked++) states.push({ ...state, lots: state.lots.map(item => item.id === id ? { ...item, blockedQty: blocked } : item) })
  }
  for (const preferred of [null, ...LOTS]) {
    const lot = state.lots.find(item => item.id === preferred)

    for (let qty = 1; qty <= MAX; qty++) {
      // Venta: solo si hay disponibles y, con lote elegido, si ese lote las cubre.
      if (qty <= free(state) && (!lot || qty <= lot.qtyOnHand - lot.blockedQty)) {
        const plan = planLotExit(state.lots, qty, { preferred: preferred ? [preferred] : [], fromBlocked: false })

        expect(plan.missing).toBe(0)
        expect(plan.takes.every(take => take.blocked === 0)).toBe(true)
        if (lot) expect(plan.takes).toEqual([{ lotId: lot.id, qty, blocked: 0 }])
        for (const sale of SALES) {
          if (state.sold[sale].length > 0) continue
          states.push({ ...taken(state, plan.takes, qty), sold: state.sold.map((items, index) => index === sale ? plan.takes.map(take => ({ lotId: take.lotId, qty: take.qty })) : items) })
        }
      }
      // Merma: puede sacar lo apartado de su lote.
      if (qty <= state.stock && (!lot || qty <= lot.qtyOnHand)) states.push(taken(state, planLotExit(state.lots, qty, { preferred: preferred ? [preferred] : [] }).takes, qty))
    }
  }
  for (const sale of SALES) {
    const pending = state.sold[sale].reduce((sum, item) => sum + item.qty, 0)

    for (let qty = 1; qty <= pending; qty++) {
      const { gives, unknown } = planLotReturn(state.sold[sale], qty)

      expect(unknown).toBe(0)
      const of = (id: string): number => gives.find(give => give.lotId === id)?.qty ?? 0

      states.push({
        stock: state.stock + qty, lots: state.lots.map(lot => ({ ...lot, qtyOnHand: lot.qtyOnHand + of(lot.id) })),
        sold: state.sold.map((items, index) => index === sale ? items.map(item => ({ ...item, qty: item.qty - of(item.lotId) })).filter(item => item.qty > 0) : items)
      })
    }
  }

  return states
}

it('en todo estado alcanzable Σ lotes = existencias, nada es negativo y lo apartado cabe en su lote', () => {
  const start: State = { stock: 0, lots: LOTS.map(id => ({ id, qtyOnHand: 0, blockedQty: 0 })), sold: [[], []] }
  const seen = new Set([JSON.stringify(start)])
  const queue = [start]
  const broken: State[] = []

  while (queue.length > 0) {
    for (const state of next(queue.pop()!)) {
      // Cota: las devoluciones podrían crecer sin límite al reponer; se exploran hasta MAX por lote.
      if (state.lots.some(lot => lot.qtyOnHand > MAX)) continue
      const key = JSON.stringify(state)

      if (seen.has(key)) continue
      seen.add(key)
      const total = state.lots.reduce((sum, lot) => sum + lot.qtyOnHand, 0)

      if (total !== state.stock || state.lots.some(lot => lot.blockedQty < 0 || lot.blockedQty > lot.qtyOnHand || lot.qtyOnHand < 0)) broken.push(state)
      queue.push(state)
    }
  }
  expect(broken).toEqual([])
  expect(seen.size).toBeGreaterThan(5000)
  process.stderr.write(`ESTADOS ${seen.size}\n`)
})
