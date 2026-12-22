/**
 * Unidades vendidas sin línea de costo por franja (ventas anteriores a que toda venta la dejara). Cada unidad con
 * costo registrado tiene al menos una unidad en su franja (una receta deja una o más por plato), así que vender más
 * de lo costeado prueba el faltante. Es un mínimo: los insumos y complementos de la misma franja pueden ocultarlo.
 */
export function uncostedUnitsBySlot (sold: Iterable<{ slot: number, units: number }>, cost: ReadonlyArray<{ slot: number, kind: string, qty: number }>): Map<number, number> {
  const missing = new Map<number, number>()

  for (const { slot, units } of sold) missing.set(slot, (missing.get(slot) ?? 0) + units)
  for (const row of cost) if (row.kind === 'SALE' && missing.has(row.slot)) missing.set(row.slot, (missing.get(row.slot) ?? 0) - row.qty)
  for (const [slot, units] of missing) if (units <= 0) missing.delete(slot)

  return missing
}
