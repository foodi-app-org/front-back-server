import type { ReturnedCost } from './correction-work'

export interface CostRow { unitType: string, unitId: string, sourceUnitId: string | null, kind: 'SALE' | 'RETURN', qty: number, costMinor: bigint | null }
export const unitKey = (row: { unitType: string, unitId: string }): string => `${row.unitType}:${row.unitId}`

/** Costo neto de la venta (vendido − devuelto); null si algo no tiene costo. */
export function netCost (rows: readonly CostRow[]): bigint | null {
  let total = 0n

  for (const row of rows) {
    if (row.costMinor === null) return null
    total += row.kind === 'SALE' ? row.costMinor : -row.costMinor
  }

  return total
}

/**
 * Costo con el que sale otra vez cada unidad de la versión nueva: el mismo con el que acaba de volver. Si no volvió (ya no
 * controla inventario, o nunca lo hizo), su costo —conocido o no— se queda en la venta original.
 */
export function returnedCosts (rows: readonly CostRow[]): Map<string, ReturnedCost> {
  const units = new Map<string, CostRow[]>()

  for (const row of rows) units.set(unitKey(row), [...units.get(unitKey(row)) ?? [], row])
  const costs = new Map<string, ReturnedCost>()

  for (const [key, all] of units) {
    const back = all.filter(row => row.kind === 'RETURN')
    const sum = (list: readonly CostRow[]): number => list.reduce((qty, row) => qty + row.qty, 0)

    if (!back.length) costs.set(key, { qty: sum(all), costMinor: 0n, keptByOriginal: true })
    else if (back.every(row => row.costMinor !== null)) costs.set(key, { qty: sum(back), costMinor: back.reduce((total, row) => total + row.costMinor!, 0n) })
  }

  return costs
}

/**
 * ¿La receta de hoy es la que se vendió? Volver a vender el plato con otra descontaría insumos que no cambiaron. Una venta
 * anterior al registro de costos no deja evidencia de productos sin inventario: eso no es un cambio de receta.
 * @param units - Lo que hoy descontarían las líneas de la venta.
 */
export function recipeProblem (rows: readonly CostRow[], units: ReadonlyArray<{ unitId: string, qty: number, dish: string | null, name: string }>): string | null {
  const sold = new Map<string, number>()
  const dishes = new Set<string>()

  for (const row of rows) {
    if (row.kind !== 'SALE' || row.unitType !== 'PRODUCT') continue
    sold.set(row.unitId, (sold.get(row.unitId) ?? 0) + row.qty)
    if (row.sourceUnitId !== null) dishes.add(row.sourceUnitId)
  }
  const wanted = new Map<string, { qty: number, name: string, recipe: boolean }>()

  for (const { unitId, qty, dish, name } of units) {
    if (dish === null && dishes.has(unitId)) return `«${name}» tenía receta cuando se vendió y hoy no. Usa una devolución y cobra de nuevo`
    const row = wanted.get(unitId)

    wanted.set(unitId, { qty: (row?.qty ?? 0) + qty, name: dish === null ? row?.name ?? name : name, recipe: dish !== null || row?.recipe === true })
  }
  for (const [unitId, { qty, name, recipe }] of wanted) {
    if (recipe && !sold.has(unitId)) return `No quedó registro de los insumos con los que se preparó «${name}». Usa una devolución y cobra de nuevo`
    if (sold.has(unitId) && sold.get(unitId) !== qty) return `La receta de «${name}» cambió después de esta venta. Usa una devolución y cobra de nuevo`
  }

  return null
}
