/**
 * Navegación del POS en teléfonos (composición compacta): catálogo ↔ carrito ↔ cobro, con rotación del
 * dispositivo, venta en espera y registro de la venta.
 *
 * Código real ejecutado: `nextCompactView` y `resolveSalesComposition`
 * (pkg-components/stories/pages/GenerateSales/sales-composition.ts).
 * Transcrito de `GenerateSales/index.tsx` (renderCompact): qué controles existen en cada vista y sus
 * `disabled`; el efecto «con líneas → vacío» (CART_EMPTIED); `handleResumePending` (CART_RESTORED);
 * `openCheckout` = `handleOpenAside(true)` (idempotente). Del contenedor: `submitLockRef` (una venta en vuelo).
 * El efecto de React se modela dentro de la misma acción que vacía el carrito: corre tras el commit,
 * antes de que el usuario pueda tocar otro control.
 *
 * Cotas: hasta 2 unidades agregadas en total, una venta en espera, 3 posturas del dispositivo, 2 rechazos del registro.
 * Fuera del modelo: importes, impuestos, stock y reservas (no cambian con la navegación), red, modales
 * secundarios (comentario, extras, origen), modo mesa.
 */
import { type CompactView, nextCompactView, resolveSalesComposition } from '../../../../pkg-components/stories/pages/GenerateSales/sales-composition'

type Posture = 'PHONE_PORTRAIT' | 'PHONE_LANDSCAPE' | 'DESKTOP'
const MEASURES: Record<Posture, { containerWidth: number, deviceShortSide: number }> = {
  PHONE_PORTRAIT: { containerWidth: 360, deviceShortSide: 360 },
  PHONE_LANDSCAPE: { containerWidth: 800, deviceShortSide: 360 },
  DESKTOP: { containerWidth: 1366, deviceShortSide: 768 }
}

let posture: Posture = 'PHONE_PORTRAIT'
let view: CompactView = 'catalog'
/** Unidades en el carrito (useSales): la única fuente de verdad. */
let lines = 0
let parked = 0
let sold = 0
let added = 0
let removed = 0
let aside = false
let submitting = false
/** Peticiones de registro enviadas y ventas registradas. */
let requests = 0
let sales = 0
let rejected = 0

const compact = (): boolean => resolveSalesComposition(MEASURES[posture]) === 'compact'
const catalogVisible = (): boolean => !aside && (!compact() || view === 'catalog')
const cartVisible = (): boolean => !aside && (!compact() || view === 'cart')
/** Efecto de GenerateSales: el carrito pasó de tener líneas a vacío. */
const emptied = (before: number): void => {
  if (before > 0 && lines === 0) view = nextCompactView(view, { type: 'CART_EMPTIED' })
}

export function rotate (to: Posture) {
  // Solo un teléfono rota; el escritorio no se convierte en teléfono.
  if (posture === 'DESKTOP' || to === 'DESKTOP' || to === posture) return
  posture = to
}

export function addProduct () {
  if (!catalogVisible() || added >= 2) return
  lines += 1
  added += 1
}

export function removeUnit () {
  if (!cartVisible() || lines === 0 || submitting) return
  const before = lines
  lines -= 1
  removed += 1
  emptied(before)
}

export function openCart () {
  // Barra inferior: solo en compacto, deshabilitada con el carrito vacío.
  if (!compact() || aside || view !== 'catalog' || lines === 0) return
  view = nextCompactView(view, { type: 'OPEN_CART' })
}

export function backToCatalog () {
  if (!compact() || aside || view !== 'cart') return
  view = nextCompactView(view, { type: 'BACK_TO_CATALOG' })
}

/** «Cobrar» (también el segundo toque de un doble toque): abrir es idempotente. */
export function openCheckout () {
  if (!cartVisible() || lines === 0 || submitting) return
  aside = true
}

export function closeCheckout () {
  if (!aside || submitting) return
  aside = false
}

/** «Confirmar venta»: el candado del contenedor deja una sola petición en vuelo. */
export function confirmSale () {
  // Cota: hasta 2 rechazos (reintentos) por exploración.
  if (!aside || lines === 0 || submitting || rejected >= 2 && requests > rejected + sales) return
  submitting = true
  requests += 1
}

export function saleRegistered () {
  if (!submitting) return
  const before = lines
  sold += lines
  lines = 0
  sales += 1
  submitting = false
  aside = false
  emptied(before)
}

export function saleRejected () {
  if (!submitting || rejected >= 2) return
  rejected += 1
  submitting = false
}

export function parkSale () {
  if (!cartVisible() || lines === 0 || submitting || parked > 0) return
  const before = lines
  parked = lines
  lines = 0
  emptied(before)
}

export function resumeParked () {
  // Menú ⋮ (visible en ambas vistas). Con venta en curso el gestor no reemplaza el carrito.
  if (aside || parked === 0 || lines > 0) return
  view = nextCompactView(view, { type: 'CART_RESTORED' })
  lines = parked
  parked = 0
}

/** La navegación nunca pierde ni duplica unidades del carrito. */
export const unitsConserved = () => added - removed === lines + parked + sold

/** La vista del carrito nunca queda mostrando un carrito vacío. */
export const cartViewHasLines = () => view !== 'cart' || lines > 0

/** El cobro nunca está abierto sobre un carrito vacío. */
export const checkoutNeedsLines = () => !aside || lines > 0

/** Una venta en vuelo siempre tiene el panel de cobro a la vista (no se navega con la venta enviándose). */
export const submittingKeepsCheckout = () => !submitting || aside

/**
 * Sin ventas duplicadas: cada petición termina registrada o rechazada (un rechazo permite reintentar),
 * hay como mucho una en vuelo y esa coincide con `submitting`.
 */
export const noDuplicateSale = () => requests - sales - rejected === (submitting ? 1 : 0)

/** Un teléfono se mantiene en compacto en ambas orientaciones; el escritorio, en dos columnas. */
export const compositionMatchesDevice = () => (posture === 'DESKTOP') !== compact()
