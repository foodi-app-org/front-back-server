/**
 * Cadena de versiones de una venta corregida (X → X-V2 → X-V3) y la columna del tablero donde cae cada una, intercaladas con
 * devoluciones del cliente (parciales, totales y pendientes por medio externo) y con el movimiento de etapas.
 *
 * Código real ejecutado: `settleSale` (sales/domain/sale-settlement.ts), `boardColumnOf` y `assertBoardTransitionAllowed`
 * (status_order/domain/services/order-board-policy.ts).
 * Transcrito: los bloqueos de `ManageSaleCorrectionsUseCase.context`, la devolución interna de `executeContent`, la marca
 * `corrected` de `SequelizeSalesFactsRepository.byReferences` y el recorrido de `saleVersionLinks`. Cada acción es UNA
 * transacción del código real con la venta bloqueada (`lockSale`): `apply` vuelve a comprobar los bloqueos.
 *
 * Cotas: una venta de 2 unidades, con o sin importe (cortesía); hasta 2 correcciones aplicadas (3 versiones); hasta 3
 * devoluciones del cliente en total; una etapa propia del comercio.
 * Fuera del modelo: dinero, caja e inventario (sales/correction), cancelaciones, cambio del medio de pago, vencimientos,
 * tope de 20 correcciones, el SQL del tablero (lo compara con este mismo dominio `sales-board-pages.integration.test.ts`) y
 * la pantalla que lee marcas y tarjetas en consultas separadas (se corrige sola al recargar).
 */
import { type SaleFacts, settleSale } from '../../../src/modules/sales/domain/sale-settlement'
import { assertBoardTransitionAllowed, boardColumnOf } from '../../../src/modules/status_order/domain/services/order-board-policy'

type RefundStatus = 'PENDING_EXTERNAL' | 'COMPLETED' | 'CANCELLED'
interface Refund { id: string, status: RefundStatus, units: number }
interface Version { price: number, stage: string, refunds: Refund[], request: 'NONE' | 'APPROVED' }
/** Fila APPLIED de `sale_corrections`: índices de versión en vez de ids. */
interface Correction { from: number, to: number, refundId: string }

const UNITS = 2
const MAX_CORRECTIONS = 2
const MAX_CUSTOMER_REFUNDS = 3
const AT = '2026-12-28T12:00:00.000Z'
const CONCLUDED = 'concluded'

let versions: Version[] = [{ price: 10, stage: '', refunds: [], request: 'NONE' }]
let corrections: Correction[] = []
let customerRefunds = 0

const activeRefunds = (version: Version): Refund[] => version.refunds.filter(refund => refund.status !== 'CANCELLED')
const committedUnits = (version: Version): number => activeRefunds(version).reduce((sum, refund) => sum + refund.units, 0)

/** `byReferences`: marca la venta cuya devolución aparece en una corrección aplicada de ella. */
const factsOf = (index: number): SaleFacts => {
  const version = versions[index]
  const internal = corrections.filter(correction => correction.from === index).map(correction => correction.refundId)

  return {
    saleId: String(index), saleReference: String(index), orderState: 4, createdAt: AT, originalMinor: BigInt(version.price * UNITS), soldUnits: UNITS,
    refunds: version.refunds.map(refund => ({
      id: refund.id, status: refund.status, amountMinor: BigInt(version.price * refund.units), units: refund.units,
      confirmedAt: refund.status === 'COMPLETED' ? AT : null, cancelledAt: refund.status === 'CANCELLED' ? AT : null, requestedAt: AT
    })),
    corrected: version.refunds.some(refund => internal.includes(refund.id))
  }
}
const columnOf = (index: number): string | null => {
  const facts = factsOf(index)

  return boardColumnOf({ idStatus: CONCLUDED, boardStatusId: versions[index].stage || null }, settleSale(facts).state === 'FULLY_REFUNDED', facts.corrected)
}
const superseded = (index: number): boolean => corrections.some(correction => correction.from === index)
/** Los tres bloqueos de `context`, uno por línea: CORRECTION_SUPERSEDED, CORRECTION_HAS_REFUNDS (solo mira la vigente) y el tope. */
const correctable = (index: number): boolean => {
  const version = superseded(index)

  if (version) return false
  if (!version && activeRefunds(versions[index]).length > 0) return false

  return corrections.length < MAX_CORRECTIONS
}
const update = (index: number, change: Partial<Version>): void => { versions = versions.map((version, at) => at === index ? { ...version, ...change } : version) }

/** Solicitud ya autorizada; aplicarla es otra transacción y en medio puede entrar una devolución. */
export function authorize (index: 0 | 1 | 2) {
  if (index >= versions.length || versions[index].request !== 'NONE' || !correctable(index)) return
  update(index, { request: 'APPROVED' })
}

export function apply (index: 0 | 1 | 2, price: 0 | 10) {
  if (index >= versions.length || versions[index].request !== 'APPROVED' || !correctable(index)) return
  const refundId = `internal-${index}`

  update(index, { request: 'NONE', refunds: [...versions[index].refunds, { id: refundId, status: 'COMPLETED', units: UNITS }] })
  corrections = [...corrections, { from: index, to: versions.length, refundId }]
  versions = [...versions, { price, stage: '', refunds: [], request: 'NONE' }]
}

/** Devolución del cliente: en efectivo queda completada; por medio externo, pendiente. */
export function refund (index: 0 | 1 | 2, units: 1 | 2, external: boolean) {
  if (index >= versions.length || customerRefunds >= MAX_CUSTOMER_REFUNDS || committedUnits(versions[index]) + units > UNITS) return
  customerRefunds++
  update(index, { refunds: [...versions[index].refunds, { id: `customer-${customerRefunds}`, status: external ? 'PENDING_EXTERNAL' : 'COMPLETED', units }] })
}

export function resolvePending (index: 0 | 1 | 2, confirmed: boolean) {
  if (index >= versions.length || !versions[index].refunds.some(refund => refund.status === 'PENDING_EXTERNAL')) return
  const target = versions[index].refunds.find(refund => refund.status === 'PENDING_EXTERNAL')

  update(index, { refunds: versions[index].refunds.map(refund => refund.id === target?.id ? { ...refund, status: confirmed ? 'COMPLETED' : 'CANCELLED' } : refund) })
}

export function move (index: 0 | 1 | 2, stage: 'kitchen' | 'concluded') {
  if (index >= versions.length) return
  try { assertBoardTransitionAllowed(CONCLUDED, 4, stage, stage === 'kitchen' ? 2 : 4, settleSale(factsOf(index)).state === 'FULLY_REFUNDED') } catch { return }
  update(index, { stage: stage === 'kitchen' ? stage : '' })
}

const indexes = (): number[] => versions.map((_, index) => index)
const last = (): number => versions.length - 1
/** `saleVersionLinks.replacedBy`. */
const replacedBy = (index: number): number | null => {
  let found: number | null = null
  let next = corrections.find(correction => correction.from === index)

  for (let hops = 0; next && hops < MAX_CORRECTIONS; hops++) {
    const to: number = next.to
    found = to
    next = corrections.find(correction => correction.from === to)
  }

  return found
}

/** «Corregida» si y solo si una corrección la reemplazó: ni una devolución real se disfraza, ni una reemplazada se anuncia como devuelta. */
export const correctedIffSuperseded = () => indexes().every(index => (columnOf(index) === 'CORRECTED') === superseded(index))
/** «Devuelta» solo la vigente, y solo si el cliente devolvió todo. */
export const refundedOnlyByCustomer = () => indexes().every(index => columnOf(index) !== 'REFUNDED' ||
  (index === last() && versions[index].refunds.filter(refund => refund.status === 'COMPLETED' && refund.id.startsWith('customer')).reduce((sum, refund) => sum + refund.units, 0) === UNITS))
/** Por muchas correcciones que tenga, la venta cuenta como un solo pedido: su versión vigente. */
export const countsAsOneOrder = () => indexes().filter(index => columnOf(index) !== 'CORRECTED').length === 1 && columnOf(last()) !== 'CORRECTED'
/** El enlace «venta real» de cualquier reemplazada llega a la vigente, y la vigente no apunta a ninguna. */
export const linkReachesLiveVersion = () => indexes().every(index => replacedBy(index) === (index === last() ? null : last()))
/** Una versión reemplazada no conserva devoluciones vivas del cliente: nadie devuelve dos veces la misma venta. */
export const supersededHasNoCustomerRefund = () => indexes().every(index => !superseded(index) || activeRefunds(versions[index]).every(refund => refund.id.startsWith('internal')))
/** Nunca se devuelven más unidades de las vendidas ni quedan datos incoherentes. */
export const settlementHasNoIssues = () => indexes().every(index => settleSale(factsOf(index)).issues.length === 0 && committedUnits(versions[index]) <= UNITS)
