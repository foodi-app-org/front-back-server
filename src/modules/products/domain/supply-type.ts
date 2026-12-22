/** Cómo consigue el negocio el producto. Ordena las opciones al subir existencias; no bloquea ninguna. */
export const SUPPLY_TYPES = ['PREPARED', 'PURCHASED'] as const
export type SupplyType = typeof SUPPLY_TYPES[number]

export const toSupplyType = (value: unknown): SupplyType | null => SUPPLY_TYPES.find(type => type === value) ?? null
