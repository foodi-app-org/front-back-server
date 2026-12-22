/**
 * Valoración del inventario (promedio móvil) y costo de ventas de UNA unidad inventariable.
 *
 * Código real ejecutado: `receive`, `issue`, `averageCost`, `divHalfUp` (inventory_valuation/domain/valuation.ts).
 * Transcrito (vive junto a SQL y no se puede importar): `InventoryValuation.lock/reconcile/open/remove`
 * (application/inventory-valuation.ts) y `SaleCosting.issue/restore/writeOff` (application/sale-costing.ts).
 * Cada acción es una transacción completa: el código real bloquea la unidad (`InventoryLedger.lock`) antes de leer.
 *
 * Cotas: existencia 0..4, una venta rastreada de hasta 2 unidades, costos de compra 1|3|10 centavos por entrada.
 * Fuera del modelo: varias unidades, recetas, PostgreSQL, diferencias de precio de factura (`adjust`).
 */
import { averageCost, divHalfUp, issue, type LayerState, receive } from '../../../src/modules/inventory_valuation/domain/valuation'

const MAX_STOCK = 4

/** Existencia física (`stock` del producto). */
let stock = 0
/** Capa de costo guardada (`valued` falso = `valueMinor` null: unidades sin costo conocido). */
let layerQty = 0
let layerValued = true
let layerValue = 0n
const current = (): LayerState => ({ qtyOnHand: layerQty, valueMinor: layerValued ? layerValue : null })
const store = (next: LayerState): void => { layerQty = next.qtyOnHand; layerValued = next.valueMinor !== null; layerValue = next.valueMinor ?? 0n }
/** Saldo de 1435 que deja el diario: entradas valoradas − salidas valoradas. */
let inventoryAccount = 0n
/** Costo de ventas neto (6135). */
let costOfSales = 0n
/** Venta rastreada (`sale_cost_lines` congeladas): unidades (0 = aún no hay venta) y costo (null = desconocido). */
let soldQty = 0
let soldCostKnown = false
let soldCost = 0n
/** Reintegros de esa venta: unidades, costo valorado acumulado y unidades reintegradas sin costo. */
let returnedQty = 0
let returnedCost = 0n
let unvaluedReturnedQty = 0
/** La capa perdió valor sin asiento (reconcile de una salida no valorada). */
let unpostedDrop = 0n

/** `InventoryValuation.lock` con capa existente: concilia con la existencia física previa al movimiento. */
const lock = (stockBefore: number): LayerState => {
  const physical = Math.max(0, stockBefore)
  const layer = current()
  if (layer.qtyOnHand === physical) return layer
  if (physical < layer.qtyOnHand) {
    const { next, costMinor } = issue(layer, layer.qtyOnHand - physical)
    unpostedDrop += costMinor ?? 0n
    return next
  }
  return { qtyOnHand: physical, valueMinor: null }
}

/** Recepción de compra valorada (goods receipt): Dr 1435. */
export function purchase (qty: 1 | 2, cost: 1 | 3 | 10) {
  if (stock + qty > MAX_STOCK) return
  let next: LayerState
  try { next = receive(lock(stock), qty, BigInt(cost)) } catch { return } // VALUATION_OPENING_REQUIRED revierte la recepción
  store(next)
  stock += qty
  inventoryAccount += BigInt(cost)
}

/** Apertura valorada (D-P13): asigna costo a las unidades que no lo tenían. Dr 1435 por el valor declarado. */
export function open (unitCost: 1 | 3) {
  if (stock <= 0) return
  const locked = lock(stock)
  if (locked.valueMinor !== null && locked.qtyOnHand > 0) return // VALUATION_ALREADY_OPEN
  const value = BigInt(unitCost) * BigInt(stock)
  store({ qtyOnHand: stock, valueMinor: value })
  inventoryAccount += value
}

/** Venta (`SaleCosting.issue` tras `decrementStock`). Solo se rastrea la primera venta para acotar el estado. */
export function sell (qty: 1 | 2) {
  if (qty > stock || soldQty > 0) return
  stock -= qty
  const locked = lock(stock + qty)
  let costMinor: bigint | null = null
  store(locked)
  if (locked.qtyOnHand >= qty) {
    const result = issue(locked, qty)
    store(result.next)
    costMinor = result.costMinor
  }
  soldQty = qty
  soldCostKnown = costMinor !== null
  soldCost = costMinor ?? 0n
  if (costMinor !== null) { inventoryAccount -= costMinor; costOfSales += costMinor }
}

/** Devolución o cancelación con reintegro (`SaleCosting.restore`, stock ya aumentado por el llamador). */
export function refund (qty: 1 | 2) {
  if (soldQty === 0) return
  const remainingQty = soldQty - returnedQty
  if (qty > remainingQty || stock + qty > MAX_STOCK) return // límite del módulo de devoluciones / VALUATION_RETURN_EXCEEDS_SALE
  const locked = lock(stock)
  const average = averageCost(locked)
  let costMinor: bigint | null = null
  if (locked.valueMinor !== null && (soldCostKnown || average !== null)) {
    if (soldCostKnown) {
      const unvaluedCost = divHalfUp(soldCost * BigInt(unvaluedReturnedQty), BigInt(soldQty))
      const remainingCost = soldCost - returnedCost - unvaluedCost
      if (remainingCost < 0n) return // VALUATION_RETURN_COST_EXCEEDED revierte la devolución
      costMinor = qty === remainingQty ? remainingCost : divHalfUp(remainingCost * BigInt(qty), BigInt(remainingQty))
    } else {
      costMinor = average! * BigInt(qty)
    }
    store(receive(locked, qty, costMinor))
    stock += qty
  } else {
    // Capa sin valor: las unidades vuelven sin costo (`lock(unit, row.stock)` con el stock ya aumentado).
    store(locked)
    stock += qty
    store(lock(stock))
  }
  returnedQty += qty
  if (costMinor === null) unvaluedReturnedQty += qty
  else { returnedCost += costMinor; inventoryAccount += costMinor; costOfSales -= costMinor }
}

/** Ajuste a la baja (`AdjustInventoryUseCase` + `SaleCosting.writeOff`): Dr pérdida / Cr 1435 al promedio. */
export function writeOff (qty: 1 | 2) {
  if (qty > stock) return
  stock -= qty
  const locked = lock(stock + qty)
  store(locked)
  if (locked.qtyOnHand < qty) return
  const result = issue(locked, qty)
  store(result.next)
  if (result.costMinor !== null) inventoryAccount -= result.costMinor
}

/**
 * Entrada manual sin costo (`stockService.restock` desde el resolver): solo pasa si `wouldLoseCost` es falso,
 * es decir, si la unidad no tiene costo conocido (capa vacía o sin valorar).
 */
export function uncostedEntry () {
  if (stock + 1 > MAX_STOCK) return
  const locked = lock(stock)
  if (locked.qtyOnHand > 0 && locked.valueMinor !== null) return // INVENTORY_COST_REQUIRED
  store(locked)
  stock += 1
}

export const layerNeverNegative = () => layerQty >= 0 && layerValue >= 0n
export const stockNeverNegative = () => stock >= 0
/** Capa agotada y valorada no conserva valor colgado. */
export const emptyLayerHasNoValue = () => layerQty > 0 || layerValue === 0n
/** Σ capas = 1435 con tolerancia 0 mientras la capa tenga valor conocido y esté conciliada con la existencia. */
export const layerMatchesInventoryAccount = () => !layerValued || layerQty !== stock || layerValue === inventoryAccount
/** Ninguna salida retira valor de la capa sin asiento. */
export const noValueLeavesWithoutEntry = () => unpostedDrop === 0n
/** Lo reintegrado nunca supera el costo congelado de la venta. */
export const returnsNeverExceedSaleCost = () => !soldCostKnown || returnedCost <= soldCost
/** Devolución total de una venta con costo conocido y reintegros valorados: el costo de ventas vuelve exactamente a cero. */
export const fullRefundRestoresCostExactly = () => !soldCostKnown || returnedQty < soldQty || unvaluedReturnedQty > 0 || costOfSales === 0n
export const returnsNeverExceedSoldUnits = () => returnedQty <= soldQty
