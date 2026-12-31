import { divHalfUp } from '@modules/inventory_valuation/domain/valuation'

/**
 * De dónde salen las unidades que entran sin compra ni devolución:
 * - COUNT: aparecieron al contar (sobrante);
 * - OPENING: ya estaban al empezar y aún no tienen costo;
 * - PRODUCTION: las preparó el propio negocio (almuerzos, postres…): no hay proveedor.
 * Las compradas entran por la factura y las devueltas por la devolución de su venta.
 */
export const INVENTORY_ENTRY_ORIGINS = ['COUNT', 'OPENING', 'PRODUCTION'] as const
export type InventoryEntryOrigin = typeof INVENTORY_ENTRY_ORIGINS[number]

export const INVENTORY_ENTRY_NOTE_MAX = 300
/** Tope de un stock que viaja como GraphQL Int. */
export const INVENTORY_STOCK_MAX = 2_147_483_647

export class InventoryEntryError extends Error {
  constructor (readonly code: string, message: string) {
    super(message)
    this.name = 'InventoryEntryError'
  }
}

export interface EntryLayer {
  qtyOnHand: number
  /** null = unidades sin costo conocido. */
  valueMinor: bigint | null
}

export interface EntryPlan {
  /** Costo por unidad informativo; null = entran sin costo. */
  unitCostMinor: bigint | null
  /** Valor de las unidades que entran. */
  valueMinor: bigint | null
  /** Valor que reciben las unidades que ya estaban sin costo (solo OPENING). */
  existingValueMinor: bigint
}

export const isCosted = (layer: EntryLayer): boolean => layer.valueMinor !== null && layer.qtyOnHand > 0

/**
 * Valor de una entrada según su origen. Invariante: un producto con costo conocido nunca recibe unidades sin
 * costo (perdería el promedio y su ganancia dejaría de calcularse). Nunca se inventa un costo: si no se conoce
 * y el producto tampoco lo tiene, las unidades entran sin costo.
 */
export function planInventoryEntry (origin: InventoryEntryOrigin, units: number, unitCostMinor: bigint | null, layer: EntryLayer): EntryPlan {
  const qty = BigInt(units)
  const given = (cost: bigint): EntryPlan => ({ unitCostMinor: cost, valueMinor: cost * qty, existingValueMinor: 0n })

  if (origin === 'OPENING') {
    if (isCosted(layer)) throw new InventoryEntryError('INVENTORY_ENTRY_ALREADY_COSTED', 'Este producto ya tiene costo. Registra las unidades como compra, conteo o preparación.')
    if (unitCostMinor === null || unitCostMinor <= 0n) throw new InventoryEntryError('INVENTORY_ENTRY_COST_REQUIRED', 'Indica cuánto te costó cada unidad')

    return { ...given(unitCostMinor), existingValueMinor: unitCostMinor * BigInt(layer.qtyOnHand) }
  }
  if (isCosted(layer)) {
    if (origin === 'PRODUCTION' && unitCostMinor !== null) return given(unitCostMinor)
    // Sobrante, o preparación sin costo indicado: promedio vigente, prorrateado sobre el valor total (sin arrastrar redondeo).
    const value = divHalfUp(layer.valueMinor! * qty, BigInt(layer.qtyOnHand))

    return { unitCostMinor: divHalfUp(layer.valueMinor!, BigInt(layer.qtyOnHand)), valueMinor: value, existingValueMinor: 0n }
  }
  if (unitCostMinor === null) return { unitCostMinor: null, valueMinor: null, existingValueMinor: 0n }
  if (layer.qtyOnHand > 0) {
    throw new InventoryEntryError('INVENTORY_ENTRY_OPENING_REQUIRED', `Hay ${layer.qtyOnHand} unidades sin costo. Registra primero su costo o deja estas unidades sin costo.`)
  }

  return given(unitCostMinor)
}
