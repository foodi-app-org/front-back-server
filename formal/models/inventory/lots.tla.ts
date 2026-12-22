/**
 * Lotes de procedencia de UNA unidad: salidas por orden de entrada, unidades apartadas y reintegros.
 *
 * Código real ejecutado: `planLotExit`, `planLotReturn`, `settleAllocations` (stock/domain/inventory-lots.ts).
 * El dominio de lotes está en desarrollo (docs/inventory-lots/STATUS.md): si cambia su firma, este modelo falla al cargar.
 * Transcrito: cómo `InventoryLots.apply` aplica las tomas y reintegros a las filas de lote
 * (stock/infrastructure/lots/inventory-lots.ts) y el apartado `LOT_HOLD` (hold-inventory-lot.usecase.ts).
 * Cada acción es una transacción con la unidad bloqueada.
 *
 * Cotas: dos lotes (A más antiguo que B), hasta 2 unidades por lote, una venta rastreada.
 * Fuera del modelo: costo del lote, vencimientos, lote LEGACY creado por migración, varias unidades, origen elegido por
 * la cuenta (`pinned`, `own`) y asignaciones previas de las reservas.
 */
import { planLotExit, planLotReturn, settleAllocations, type LotState } from '../../../src/modules/stock/domain/inventory-lots'

type LotId = 'A' | 'B'
const MAX = 2

let onHandA = 0
let onHandB = 0
let blockedA = 0
let blockedB = 0
/** Existencia física del producto (`stock`). */
let stock = 0
/** Unidades de la venta rastreada pendientes de reintegrar, por lote. */
let soldA = 0
let soldB = 0
let sold = false
/** Unidades que salieron o volvieron sin que ningún lote las respalde. */
let unattributed = 0
/** La venta tomó del lote nuevo dejando unidades libres en el antiguo. */
let skippedOldest = false

const lots = (): LotState[] => [{ id: 'A', qtyOnHand: onHandA, blockedQty: blockedA }, { id: 'B', qtyOnHand: onHandB, blockedQty: blockedB }]

const exit = (qty: number, preferred: LotId | null, fromBlocked: boolean): void => {
  const plan = planLotExit(lots(), qty, { preferred: preferred === null ? [] : [preferred], fromBlocked })
  for (const take of plan.takes) {
    if (take.lotId === 'A') { onHandA -= take.qty; blockedA -= take.blocked } else { onHandB -= take.qty; blockedB -= take.blocked }
  }
  unattributed += plan.missing
  stock -= qty
}

/** Entrada (recepción, producción, conteo): unidades nuevas a su lote. */
export function receive (lot: LotId, qty: 1 | 2) {
  if ((lot === 'A' ? onHandA : onHandB) + qty > MAX) return
  if (lot === 'A') onHandA += qty; else onHandB += qty
  stock += qty
}

/** Venta: sale lo disponible (existencia − apartado) por orden de entrada. */
export function sell (qty: 1 | 2) {
  if (sold) return
  const available = stock - blockedA - blockedB
  if (qty > available) return
  const beforeA = onHandA
  const beforeB = onHandB
  exit(qty, null, false)
  soldA = beforeA - onHandA
  soldB = beforeB - onHandB
  skippedOldest = soldB > 0 && onHandA - blockedA > 0
  sold = true
}

/** Apartar unidades de un lote (daño, vencimiento): reserva `LOT_HOLD`, nunca más que lo libre del lote. */
export function hold (lot: LotId) {
  const free = lot === 'A' ? onHandA - blockedA : onHandB - blockedB
  if (free < 1) return
  if (lot === 'A') blockedA += 1; else blockedB += 1
}

/** Merma de un lote elegido: saca primero sus unidades apartadas. */
export function writeOff (lot: LotId) {
  if ((lot === 'A' ? onHandA : onHandB) < 1) return
  exit(1, lot, true)
}

/** Devolución con reintegro: vuelve primero a lo último que salió de la venta. */
export function refund (qty: 1 | 2) {
  if (!sold || qty > soldA + soldB) return
  const plan = planLotReturn([{ lotId: 'A', qty: soldA }, { lotId: 'B', qty: soldB }], qty)
  for (const give of plan.gives) {
    if (give.lotId === 'A') { onHandA += give.qty; soldA -= give.qty } else { onHandB += give.qty; soldB -= give.qty }
  }
  unattributed += plan.unknown
  stock += qty
}

/** Σ lotes = existencia del producto. */
export const lotsAddUpToStock = () => onHandA + onHandB === stock
export const lotsNeverNegative = () => onHandA >= 0 && onHandB >= 0 && blockedA >= 0 && blockedB >= 0 && soldA >= 0 && soldB >= 0
/** Lo apartado de un lote nunca supera lo que el lote tiene. */
export const blockedWithinLot = () => blockedA <= onHandA && blockedB <= onHandB
/** Con lotes que cubren la existencia, ninguna salida ni reintegro queda sin lote. */
export const everyUnitHasALot = () => unattributed === 0
/** FIFO: la venta no toma del lote nuevo mientras el antiguo tenga unidades libres. */
export const saleTakesOldestFirst = () => !skippedOldest
/** Asignación de una reserva viva: en cada lote asignado + apartado ≤ existencias, y solo queda corta si no hay libres. */
export const allocationsFitTheLots = () => {
  const sellable = Math.max(0, onHandA - blockedA) + Math.max(0, onHandB - blockedB)
  const allocations = settleAllocations(lots(), [{ id: 'r', outstanding: 2, allocations: [] }]).get('r') ?? []
  const inA = allocations.filter(item => item.lotId === 'A').reduce((sum, item) => sum + item.qty, 0)
  const inB = allocations.filter(item => item.lotId === 'B').reduce((sum, item) => sum + item.qty, 0)
  return inA + blockedA <= onHandA && inB + blockedB <= onHandB && inA + inB === Math.min(2, sellable)
}
