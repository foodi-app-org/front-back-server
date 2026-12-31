/**
 * Saved arrangement of a table on the floor plan (meters / radians, top view):
 * table center and rotation, plus each chair relative to the table (so moving or
 * rotating the table carries its chairs). Stored as JSON in store_tables.floorLayout.
 */
export interface ChairPlacement { x: number; z: number; rotation: number }
export interface FloorLayout { x: number; z: number; rotation: number; chairs: ChairPlacement[] | null }

/** The plan is at most 200 m wide; a chair stays within 4 m of its table. */
const PLAN_LIMIT = 100
const CHAIR_LIMIT = 4
const MAX_CHAIRS = 30
const finite = (value: unknown, limit: number): number | null => {
  const number = Number(value)

  return Number.isFinite(number) && Math.abs(number) <= limit ? Math.round(number * 1000) / 1000 : null
}
/** Any angle → (−π, π]. */
const angle = (value: unknown): number | null => {
  const number = Number(value)

  if (!Number.isFinite(number)) return null
  const wrapped = Math.atan2(Math.sin(number), Math.cos(number))

  return Math.round(wrapped * 10000) / 10000
}

/**
 * Validates and normalizes a layout coming from a client.
 * @param raw - Untrusted JSON.
 * @returns Normalized layout, or the reason it is invalid.
 */
export const normalizeFloorLayout = (raw: unknown): { layout: FloorLayout } | { error: string } => {
  const value = typeof raw === 'string' ? safeParse(raw) : raw

  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { error: 'Distribución inválida' }
  const input = value as Record<string, unknown>
  const x = finite(input.x, PLAN_LIMIT)
  const z = finite(input.z, PLAN_LIMIT)
  const rotation = angle(input.rotation ?? 0)

  if (x === null || z === null || rotation === null) return { error: 'Posición de la mesa fuera del plano' }
  if (input.chairs === null || input.chairs === undefined) return { layout: { x, z, rotation, chairs: null } }
  if (!Array.isArray(input.chairs) || input.chairs.length > MAX_CHAIRS) return { error: `Máximo ${MAX_CHAIRS} sillas por mesa` }
  const chairs: ChairPlacement[] = []

  for (const chair of input.chairs as unknown[]) {
    const item = (chair ?? {}) as Record<string, unknown>
    const cx = finite(item.x, CHAIR_LIMIT)
    const cz = finite(item.z, CHAIR_LIMIT)
    const cr = angle(item.rotation ?? 0)

    if (cx === null || cz === null || cr === null) return { error: 'Una silla quedó demasiado lejos de su mesa' }
    chairs.push({ x: cx, z: cz, rotation: cr })
  }

  return { layout: { x, z, rotation, chairs } }
}

/**
 * Stored JSON → layout (null when absent or corrupted: the plan falls back to automatic).
 * @param raw - Column value.
 * @returns Layout or null.
 */
export const readFloorLayout = (raw: unknown): FloorLayout | null => {
  if (raw === null || raw === undefined || raw === '') return null
  const result = normalizeFloorLayout(raw)

  return 'layout' in result ? result.layout : null
}

function safeParse (text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
