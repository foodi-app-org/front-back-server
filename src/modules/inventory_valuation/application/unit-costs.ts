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
  const range = { fromMs: from.getTime(), toMs: to.getTime() }
  const totals = new Map<string, UnitCostTotals>()
  let returnedUnknown = 0

  for (const row of await store.unitTotals(range)) {
    const key = `${row.unitType}:${row.unitId}`
    const current = totals.get(key) ?? { costMinor: 0n, unknownQty: 0, soldQty: 0 }
    const isReturn = row.kind === 'RETURN'

    if (isReturn) returnedUnknown += row.unknownQty
    totals.set(key, {
      costMinor: current.costMinor + (isReturn ? -row.costMinor : row.costMinor),
      unknownQty: current.unknownQty + row.unknownQty,
      soldQty: current.soldQty + (isReturn ? 0 : row.qty)
    })
  }
  // Sin devoluciones sin costo no hay nada que compensar. Con ellas se compara venta por venta: solo se anulan una venta
  // sin costo y su propia devolución; si la venta es de otro periodo, o de otra unidad, sigue faltando su costo.
  if (returnedUnknown > 0) {
    for (const total of totals.values()) total.unknownQty = 0
    for (const open of await store.openUnknownUnits(range)) {
      const total = totals.get(`${open.unitType}:${open.unitId}`)

      if (total) total.unknownQty = open.qty
    }
  }

  return totals
}
