/**
 * Modelo TLA-ts de las existencias por lote. Ejecuta las reglas REALES (`inventory-lots.ts`); aquí solo se modela lo que
 * hace el servidor alrededor. Cada acción es una transacción con la unidad bloqueada; los intercalados sin bloqueo, las caídas
 * y los reintentos están en `concurrency/stock-transaction`.
 * `node formal/run.mjs inventory/lot-allocations`. `inventory/lots` cubre salidas y reintegros sin origen elegido.
 *
 * Cotas: 2 lotes (propio 2, proveedor 1), 2 cuentas, 1 venta directa, cantidades 1–2, 1 devolución por venta y 1 recepción.
 * Fuera del modelo: ventas de varias líneas (el orden de las elecciones se recorre en `inventory-lots.test.ts`), SQL, varios procesos sin bloqueo, costos y otros comercios (cubiertos por pruebas de integración).
 */
import { type LotAllocation, planLotExit, planLotReturn, planSaleExit, settleAllocations } from '../../../src/modules/stock/domain/inventory-lots'

type Lot = 'own' | 'buy'
type Tab = 't1' | 't2'
interface TabState { need: number, own: number, ownPinned: boolean, buy: number, buyPinned: boolean, state: 'idle' | 'open' | 'paid' }
/** Lo que una venta sacó de cada lote y aún no vuelve; `first` = de cuál salió primero. */
interface SaleState { own: number, buy: number, first: Lot }

const LOTS = ['own', 'buy'] as const
const IDLE: TabState = { need: 0, own: 0, ownPinned: false, buy: 0, buyPinned: false, state: 'idle' }
const UNSOLD: SaleState = { own: 0, buy: 0, first: 'own' }
const start = () => ({
  stock: 3, ownQty: 2, ownBlocked: 0, buyQty: 1, buyBlocked: 0, received: false, expired: false,
  t1: { ...IDLE }, t2: { ...IDLE }, s1: { ...UNSOLD }, s2: { ...UNSOLD }, direct: { ...UNSOLD }, directPaid: false,
  /** Una venta sacó lo apartado, o de un lote vencido más de lo que la cuenta tenía. */
  soldUnsellable: false,
  /** Se rechazó el cobro de una cuenta que tenía todas sus unidades asignadas. */
  refusedOwn: false
})
type Db = ReturnType<typeof start>

let db: Db = start()

const qtyOf = (state: Db, lot: Lot): number => lot === 'own' ? state.ownQty : state.buyQty
const blockedOf = (state: Db, lot: Lot): number => lot === 'own' ? state.ownBlocked : state.buyBlocked
const allocationsOf = (tab: TabState): LotAllocation[] => [{ lotId: 'own', qty: tab.own, pinned: tab.ownPinned }, { lotId: 'buy', qty: tab.buy, pinned: tab.buyPinned }].filter(item => item.qty > 0)
const held = (state: Db, lot: Lot, pinned: boolean): number =>
  [state.t1, state.t2].reduce((sum, tab) => sum + (!pinned || (lot === 'own' ? tab.ownPinned : tab.buyPinned) ? tab[lot] : 0), 0)
const lotsOf = (state: Db) => LOTS.map(id => ({
  id, origin: id === 'own' ? 'PRODUCTION' as const : 'PURCHASE' as const, thirdPartyId: id === 'own' ? null : 'andina', qtyOnHand: qtyOf(state, id), blockedQty: blockedOf(state, id), reservedQty: held(state, id, false), pinnedQty: held(state, id, true), expired: id === 'buy' && state.expired
}))
const available = (state: Db): number => state.stock - state.t1.need - state.t2.need - state.ownBlocked - state.buyBlocked
/** `InventoryLots.pin`: lo vencido no se elige. */
const choosable = (state: Db, lot: Lot): number => lot === 'buy' && state.expired ? 0 : qtyOf(state, lot) - blockedOf(state, lot) - held(state, lot, true)

const withAllocations = (tab: TabState, items: readonly LotAllocation[]): TabState => {
  const [own, buy] = [items.find(item => item.lotId === 'own'), items.find(item => item.lotId === 'buy')]
  return { need: tab.need, own: own?.qty ?? 0, ownPinned: own?.pinned ?? false, buy: buy?.qty ?? 0, buyPinned: buy?.pinned ?? false, state: tab.state }
}
/** `InventoryLots.settle`. */
const settle = (state: Db): Db => {
  const next = settleAllocations(lotsOf(state), [
    { id: 't1', outstanding: state.t1.need, allocations: allocationsOf(state.t1) }, { id: 't2', outstanding: state.t2.need, allocations: allocationsOf(state.t2) }])
  return { ...state, t1: withAllocations(state.t1, next.get('t1') ?? []), t2: withAllocations(state.t2, next.get('t2') ?? []) }
}
/** `InventoryLots.exit`: una venta usa `planSaleExit`; una merma, `planLotExit`. */
const leave = (state: Db, qty: number, preferred: Lot[], fromBlocked: boolean, own: LotAllocation[]): { state: Db, sold: SaleState, covered: boolean } => {
  const { takes, covered, missing } = fromBlocked
    ? { ...planLotExit(lotsOf(state), qty, { preferred }), covered: true }
    : planSaleExit(lotsOf(state), qty, { stockOrigin: preferred.length > 0 ? `LOT:${preferred[0]}` : null, own: new Map(own.map(item => [item.lotId, item.qty])) })
  const [a, b] = [takes.find(take => take.lotId === 'own'), takes.find(take => take.lotId === 'buy')]
  const mine = own.find(item => item.lotId === 'buy')?.qty ?? 0
  const unsellable = !fromBlocked && (takes.some(take => take.blocked > 0) || (state.expired && (b?.qty ?? 0) > mine))
  return {
    // `InventoryLots.exit` rechaza la venta si lo elegido no la cubre o si lo que falta está vencido o apartado.
    covered: covered && (fromBlocked || missing === 0),
    state: { ...state, soldUnsellable: state.soldUnsellable || unsellable, stock: state.stock - qty, ownQty: state.ownQty - (a?.qty ?? 0), ownBlocked: state.ownBlocked - (a?.blocked ?? 0), buyQty: state.buyQty - (b?.qty ?? 0), buyBlocked: state.buyBlocked - (b?.blocked ?? 0) },
    sold: { own: a?.qty ?? 0, buy: b?.qty ?? 0, first: takes[0]?.lotId === 'buy' ? 'buy' : 'own' }
  }
}

/** Pide unidades para una cuenta, con o sin origen elegido. */
export const reserve = (tab: Tab, qty: 1 | 2, choice: Lot | null) => {
  if (db[tab].state !== 'idle' || available(db) < qty) return
  if (choice !== null && choosable(db, choice) < qty) return
  const items = choice === null ? [] : [{ lotId: choice, qty, pinned: true }]
  db = settle({ ...db, [tab]: withAllocations({ ...IDLE, need: qty, state: 'open' }, items) })
}
/** Anula lo pedido. */
export const release = (tab: Tab) => {
  if (db[tab].state !== 'open') return
  db = settle({ ...db, [tab]: { ...IDLE } })
}
/** Cobra la cuenta. Un reintento encuentra la venta registrada y no hace nada. */
export const charge = (tab: Tab) => {
  if (db[tab].state !== 'open' || db.stock < db[tab].need) return
  const { need } = db[tab]
  const out = leave({ ...db, [tab]: { ...IDLE, state: 'paid' } }, need, [], false, allocationsOf(db[tab]))
  if (!out.covered) {
    db = { ...db, refusedOwn: db.refusedOwn || db[tab].own + db[tab].buy === need }
    return
  }
  db = settle(tab === 't1' ? { ...out.state, s1: out.sold } : { ...out.state, s2: out.sold })
}
/** Venta directa, con o sin origen elegido. */
export const sell = (qty: 1 | 2, choice: Lot | null) => {
  if (db.directPaid || available(db) < qty) return
  const out = leave(db, qty, choice === null ? [] : [choice], false, [])
  if (!out.covered) return
  db = settle({ ...out.state, direct: out.sold, directPaid: true })
}
/** Devuelve una unidad (o cancela la venta completa) a los lotes de los que salió. */
export const refund = (sale: 's1' | 's2' | 'direct', whole: boolean) => {
  const { own, buy, first } = db[sale]
  if (own + buy === 0) return
  const sold = [{ lotId: 'own', qty: own }, { lotId: 'buy', qty: buy }]
  const { gives } = planLotReturn(first === 'own' ? sold : [sold[1], sold[0]], whole ? own + buy : 1)
  const back = (lot: Lot): number => gives.find(give => give.lotId === lot)?.qty ?? 0
  const [a, b] = [back('own'), back('buy')]
  db = settle({ ...db, stock: db.stock + (whole ? own + buy : 1), ownQty: db.ownQty + a, buyQty: db.buyQty + b, [sale]: { own: own - a, buy: buy - b, first } })
}
/** Recepción de una unidad del proveedor. */
export const receive = () => {
  if (db.received) return
  db = settle({ ...db, received: true, stock: db.stock + 1, buyQty: db.buyQty + 1 })
}
/** Merma aprobada de una unidad de un lote, aunque esté comprometida. */
export const waste = (lot: Lot) => {
  if (qtyOf(db, lot) < 1) return
  db = settle(leave(db, 1, [lot], true, []).state)
}
/** Aparta por daño o vencimiento lo que el lote tenga libre. */
export const block = (lot: Lot, expires: boolean) => {
  if ((expires && (lot !== 'buy' || db.expired))) return
  const free = Math.max(0, qtyOf(db, lot) - blockedOf(db, lot) - held(db, lot, false))
  if (free === 0 && !expires) return
  db = settle({ ...db, expired: db.expired || expires, ownBlocked: db.ownBlocked + (lot === 'own' ? free : 0), buyBlocked: db.buyBlocked + (lot === 'buy' ? free : 0) })
}
/** Σ lotes = existencia física, nunca negativa. */
export const lotsMatchStock = () => db.stock >= 0 && db.ownQty >= 0 && db.buyQty >= 0 && db.ownQty + db.buyQty === db.stock
/** Lo asignado y lo apartado caben en su lote. */
export const noOverbooking = () => LOTS.every(lot => blockedOf(db, lot) >= 0 && blockedOf(db, lot) + held(db, lot, false) <= qtyOf(db, lot))
/** Una cuenta no tiene asignado más de lo que pidió. */
export const allocatedWithinNeed = () => [db.t1, db.t2].every(tab => tab.own + tab.buy <= tab.need)
/** Una cuenta solo queda corta si no hay unidades libres que se puedan vender. */
export const shortOnlyWithoutStock = () => [db.t1, db.t2].every(tab => tab.own + tab.buy === tab.need) ||
  lotsOf(db).every(lot => lot.expired || lot.qtyOnHand - lot.blockedQty - lot.reservedQty <= 0)
/** Lo vencido o dañado que la cuenta no tenía asignado no se vende. */
export const neverSellsUnsellable = () => !db.soldUnsellable
/** Una cuenta con todas sus unidades asignadas siempre se puede cobrar, aunque hayan vencido (N10). */
export const allocatedAccountsCanPay = () => !db.refusedOwn
