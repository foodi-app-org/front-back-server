/**
 * Cierre de un turno por quien lo abrió o por el propietario que lo toma con motivo (el cajero no volvió).
 *
 * Código real ejecutado: `ownerCloseNote`, `ownerCloseNoteOf`, `joinReasons` (cash_management/domain/services/owner-close.ts).
 * Transcrito: `CashOperations.begin/count/recount/approve/finalize` (una transacción con candado del turno por acción) y la
 * venta en efectivo (`postMovement` + `assertOpen`). Cada pantalla guarda la versión que leyó: leer y enviar son pasos
 * separados, así que la otra persona puede intervenir entre ambos.
 *
 * Cotas: un turno, un cajero y un propietario, base 1, hasta dos ventas de 1, conteo con o sin faltante de 1, tolerancia 0,
 * hasta dos conteos. Fuera del modelo: varias cajas, denominaciones, base retenida, traslado, asientos y supervisores.
 */
import { joinReasons, ownerCloseNote, ownerCloseNoteOf } from '../../../src/modules/cash_management/domain/services/owner-close'

type Who = 'cashier' | 'owner'
type Status = 'OPEN' | 'CLOSING' | 'PENDING_APPROVAL' | 'CLOSED'

let status: Status = 'OPEN'
let version = 1
let expected = 1
let sales = 0
let counts = 0
/** -1: sin conteo elegido. */
let counted = -1
let approved = false
let reason: string | null = null
let closedBy: 'NONE' | Who = 'NONE'
let closings = 0
/** Saldo esperado en el conteo vigente. */
let expectedAtCount = 0
/** El propietario ya tomó el turno. */
let taken = false
let seenCashier = 0
let seenOwner = 0

const NOTE = ownerCloseNote('no volvió')
const seen = (who: Who): number => who === 'cashier' ? seenCashier : seenOwner
const closer = (who: Who): boolean => who === 'cashier' || ownerCloseNoteOf(reason) !== null

export function look (who: Who) { if (who === 'cashier') seenCashier = version; else seenOwner = version }

export function sell () {
  if (status !== 'OPEN' || sales >= 2) return
  sales += 1
  expected += 1
  version += 1
}

export function begin (who: Who) {
  if (seen(who) !== version || status === 'CLOSED') return
  if (who === 'owner') {
    if (status !== 'OPEN' && ownerCloseNoteOf(reason) !== null) return
    if (status === 'OPEN') status = 'CLOSING'
    reason = joinReasons(NOTE, reason)
    taken = true
    version += 1
    return
  }
  if (status !== 'OPEN') return
  status = 'CLOSING'
  version += 1
}

/** Primer conteo o reconteo, antes de aprobar. */
export function count (who: Who, missing: 0 | 1) {
  if (seen(who) !== version || !closer(who) || approved || counts >= 2) return
  if (status !== 'CLOSING' && status !== 'PENDING_APPROVAL') return
  counted = expected - missing
  expectedAtCount = expected
  counts += 1
  status = missing === 0 ? 'CLOSING' : 'PENDING_APPROVAL'
  reason = ownerCloseNoteOf(reason)
  version += 1
}

export function approve () {
  if (seenOwner !== version || status !== 'PENDING_APPROVAL') return
  status = 'CLOSING'
  approved = true
  reason = joinReasons(ownerCloseNoteOf(reason), '[SUPERVISOR] ok')
  version += 1
}

export function finalize (who: Who) {
  if (seen(who) !== version || !closer(who) || status !== 'CLOSING' || counted < 0) return
  if (counted !== expected && !approved) return
  status = 'CLOSED'
  closedBy = who
  closings += 1
  version += 1
}

/** El turno se cierra una sola vez. */
export const closedOnce = () => closings === (status === 'CLOSED' ? 1 : 0)
/** Si cerró el propietario, el motivo está guardado. */
export const ownerCloseIsExplained = () => closedBy !== 'owner' || ownerCloseNoteOf(reason) === NOTE
/** Una diferencia nunca se cierra sin aprobación, y la aprobación deja su propio motivo. */
export const varianceIsApproved = () => status !== 'CLOSED' || counted === expected || (approved && (reason ?? '').includes('[SUPERVISOR] ok'))
/** Ninguna venta entra después de contar: el conteo con el que se cierra incluye todas las ventas. */
export const everySaleIsInTheCount = () => expected === 1 + sales && (counted < 0 || expectedAtCount === expected)
/** Recontar, aprobar y cerrar conservan el motivo del propietario. */
export const ownerNoteIsKept = () => !taken || ownerCloseNoteOf(reason) === NOTE
