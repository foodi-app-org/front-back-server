/**
 * Transmisión de una factura electrónica: envío, consulta, contingencia tipo 04, caídas y respuestas perdidas.
 *
 * Código real ejecutado: `afterAttempt`, `operationFor`, `acceptedVersion`, `canMove` (electronic_invoicing/domain/lifecycle.ts).
 * Transcrito: `FiscalRepository.claim/finish` (cada uno, una transacción) y `FiscalEngine.transmit`.
 * `claim` = arrendamiento; `deliver` = el envío sale a la red; `respond` = la DIAN procesa y contesta; `lose` = la respuesta se
 * pierde o tarda; `late` = la DIAN procesa después un envío cuya respuesta se perdió; `finish` = se guarda el resultado;
 * `crash` = muere el proceso; `expire` = vence el arrendamiento.
 *
 * Cotas: un documento, un trabajador vivo a la vez (el arrendamiento lo garantiza), 4 consultas perdidas antes del umbral.
 * Fuera del modelo: el reloj, credenciales, red local caída, set de pruebas y rechazo tras contingencia con dos versiones.
 */
import { acceptedVersion, afterAttempt, canMove, type DocumentStatus, operationFor } from '../../../src/modules/electronic_invoicing/domain/lifecycle'

type Version = 'NONE' | 'V01' | 'V04'
type Result = 'NONE' | 'ACCEPTED' | 'NOT_FOUND' | 'LOST'
const LOST_BEFORE = 4

let status: DocumentStatus = 'READY'
let contingency = false
let contingencySent = false
/** Versión que el comercio considera vigente. */
let current: Version = 'V01'
let unconfirmed = false
let failures = 0
/** Trabajador vivo. */
let step: 'IDLE' | 'CLAIMED' | 'ANSWERED' = 'IDLE'
let operation: 'SEND' | 'QUERY' = 'SEND'
let result: Result = 'NONE'
/** Lo que la DIAN validó y los envíos que aún puede procesar. */
let registered: Version = 'NONE'
let pending01 = false
let pending04 = false
let illegalMove = false

const move = (to: DocumentStatus): void => {
  if (!canMove(status, to)) illegalMove = true
  status = to
}

export function claim () {
  if (step !== 'IDLE' || (status !== 'READY' && status !== 'UNCERTAIN')) return
  operation = operationFor(status)
  if (status === 'READY' && contingency) contingencySent = true
  move('SENDING')
  step = 'CLAIMED'
  result = 'NONE'
}

/** La DIAN procesa el envío y su respuesta llega. Un duplicado no cambia lo registrado y no afirma aceptación. */
export function respond () {
  if (step !== 'CLAIMED') return
  if (operation === 'QUERY') result = registered === 'NONE' ? 'NOT_FOUND' : 'ACCEPTED'
  else if (registered === 'NONE') { registered = current; result = 'ACCEPTED' } else result = 'LOST'
  step = 'ANSWERED'
}

/** La respuesta se pierde: si era un envío, la DIAN puede procesarlo después o nunca. */
export function lose () {
  if (step !== 'CLAIMED' || failures > LOST_BEFORE) return
  if (operation === 'SEND') { if (current === 'V01') pending01 = true; else pending04 = true }
  result = 'LOST'
  step = 'ANSWERED'
}

export function late (version: 'V01' | 'V04') {
  if (version === 'V01' ? !pending01 : !pending04) return
  if (version === 'V01') pending01 = false
  else pending04 = false
  if (registered === 'NONE') registered = version
}

export function finish () {
  if (step !== 'ANSWERED') return
  step = 'IDLE'
  if (status !== 'SENDING') return
  const kind = result === 'LOST' ? 'SERVICE_FAILURE' : result === 'ACCEPTED' ? 'ACCEPTED' : 'NOT_FOUND'
  const next = afterAttempt({ kind }, 'INVOICE', kind === 'SERVICE_FAILURE' ? failures + 1 : failures, 1, contingency)
  if (kind === 'SERVICE_FAILURE' && failures <= LOST_BEFORE) failures += 1
  if (kind === 'ACCEPTED') {
    failures = 0
    const version = acceptedVersion(contingency, contingencySent, operation)
    if (version === 'PREVIOUS') { current = 'V01'; contingency = false }
    unconfirmed = version === 'UNCONFIRMED'
  }
  if (next.contingency) { contingency = true; current = 'V04' }
  move(next.status)
}

/** Muere tras tomarlo: el envío pudo haber salido o no. */
export function crash (sent: boolean) {
  if (step === 'IDLE') return
  if (step === 'CLAIMED' && sent && operation === 'SEND') { if (current === 'V01') pending01 = true; else pending04 = true }
  step = 'IDLE'
}

/** Arrendamiento vencido: resultado desconocido, se consulta. */
export function expire () {
  if (step !== 'IDLE' || status !== 'SENDING') return
  operation = operationFor('UNCERTAIN')
  step = 'CLAIMED'
  result = 'NONE'
}

/** Solo se afirma aceptación si la DIAN lo registró. */
export const acceptedMeansRegistered = () => status !== 'ACCEPTED' || registered !== 'NONE'
/** El XML vigente es el que la DIAN validó, o se declara que falta confirmarlo. */
export const acceptedVersionMatches = () => status !== 'ACCEPTED' || unconfirmed || current === registered
/** Nunca queda como solo pendiente de enviar la versión 04 sin conservar que pudo salir. */
export const contingencySendIsRemembered = () => registered !== 'V04' || contingencySent
export const onlyLegalTransitions = () => !illegalMove
