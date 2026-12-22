import { createSaleCostStore } from '../infrastructure/persistence/create-sale-cost-store'
import type { SaleCostStore } from './sale-cost-store'

/** `soldQty`: unidades vendidas con línea de costo (en un plato con receta, unidades de insumo); si son menos que las vendidas, falta costo. */
export interface UnitCostTotals { costMinor: bigint, unknownQty: number, soldQty: number }

/**
 * Costo neto (ventas − reintegros) por unidad del catálogo reconocido en [from, to), desde el costo congelado (F11).
 * Una venta cuenta en el instante de la venta y un reintegro en el de su confirmación (`recognizedAtMs`), aunque
 * viva en la partición de la venta original. Clave `PRODUCT:<id>` | `EXTRA:<id>`; los insumos de receta se
 * atribuyen al plato vendido. Sin tablas de valoración devuelve vacío.
 */
export async function loadUnitCosts (storeId: string, from: Date, to: Date, store: SaleCostStore = createSaleCostStore(storeId, null)): Promise<Map<string, UnitCostTotals>> {
  if (!await store.ready()) return new Map()
  const totals = new Map<string, UnitCostTotals>()
  for (const row of await store.unitTotals({ fromMs: from.getTime(), toMs: to.getTime() })) {
    const key = `${row.unitType}:${row.unitId}`
    const current = totals.get(key) ?? { costMinor: 0n, unknownQty: 0, soldQty: 0 }
    const sign = row.kind === 'RETURN' ? -1n : 1n
    // Una devolución sin costo de una venta sin costo no deja pendiente: solo cuentan las ventas sin costo netas.
    const unknown = row.kind === 'RETURN' ? -row.unknownQty : row.unknownQty
    totals.set(key, { costMinor: current.costMinor + sign * row.costMinor, unknownQty: current.unknownQty + unknown, soldQty: current.soldQty + (row.kind === 'SALE' ? row.qty : 0) })
  }
  for (const total of totals.values()) total.unknownQty = Math.max(0, total.unknownQty)

  return totals
}
