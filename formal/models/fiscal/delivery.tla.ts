/**
 * Entrega por correo de un documento validado: envío automático con reintentos, envíos a mano, caídas y resultados desconocidos.
 *
 * Transcrito: `FiscalRepository.openDelivery/closeDelivery` (cada uno, una transacción) y `FiscalDeliveryService.send`.
 * `autoOpen`/`manualOpen` = se registra antes de salir; `transmit` = el servidor de correo responde, rechaza sin recibir nada o
 * se corta (pudo haber salido o no); `close` = se guarda el resultado; `crash` = muere el proceso; `accept` = la DIAN valida una
 * factura que ya podía entregarse a mano en contingencia, sin esa validación.
 *
 * Cotas: un documento, un destinatario, dos procesos automáticos, un envío a mano, 3 intentos (el código los repite hasta cerrar la ventana).
 * Fuera del modelo: el reloj de las esperas, la ventana de 3 días, otros destinatarios y varios envíos a mano (los decide una persona).
 */
type Row = 'NONE' | 'SENDING' | 'SENT' | 'FAILED' | 'RETRY' | 'SKIPPED'
type Worker = 'IDLE' | 'OPENED' | 'DELIVERED' | 'NOT_SENT' | 'UNKNOWN'
type Outcome = 'DELIVERED' | 'NOT_SENT' | 'CUT_BEFORE' | 'CUT_AFTER'
type Actor = 'A' | 'B' | 'MANUAL'
const MAX_ATTEMPTS = 3

let auto: Row = 'NONE'
let manual: Row = 'NONE'
let attempts = 0
let accepted = false
/** El envío a mano se abrió con el documento ya validado. */
let manualValidated = false
let a: Worker = 'IDLE'
let b: Worker = 'IDLE'
let person: Worker = 'IDLE'
/** Correos que de verdad salieron por cada vía. */
let autoMails = 0
let manualMails = 0
/** Se abrió un envío automático con uno a mano ya enviado o en curso. */
let openedOverManual = false

export function accept () { accepted = true }

export function autoOpen (worker: 'A' | 'B') {
  if ((worker === 'A' ? a : b) !== 'IDLE') return
  if (!accepted || (auto !== 'NONE' && auto !== 'RETRY')) return
  if (manualValidated && (manual === 'SENT' || manual === 'SENDING')) { auto = auto === 'NONE' ? 'SKIPPED' : 'FAILED'; return }
  auto = 'SENDING'
  attempts += 1
  if (manualValidated && manualMails > 0 && manual !== 'FAILED') openedOverManual = true
  if (worker === 'A') a = 'OPENED'
  else b = 'OPENED'
}

export function manualOpen () {
  if (person !== 'IDLE' || manual !== 'NONE') return
  manual = 'SENDING'
  person = 'OPENED'
  manualValidated = accepted
}

export function transmit (actor: Actor, outcome: Outcome) {
  const worker = actor === 'A' ? a : actor === 'B' ? b : person
  if (worker !== 'OPENED') return
  const left = outcome === 'DELIVERED' || outcome === 'CUT_AFTER'
  const next: Worker = outcome === 'DELIVERED' ? 'DELIVERED' : outcome === 'NOT_SENT' ? 'NOT_SENT' : 'UNKNOWN'
  if (actor === 'MANUAL') { if (left) manualMails += 1; person = next; return }
  if (left) autoMails += 1
  if (actor === 'A') a = next
  else b = next
}

export function close (actor: Actor) {
  const worker = actor === 'A' ? a : actor === 'B' ? b : person
  if (worker === 'IDLE' || worker === 'OPENED') return
  if (actor === 'MANUAL') { manual = worker === 'DELIVERED' ? 'SENT' : 'FAILED'; person = 'IDLE'; return }
  if (auto === 'SENDING') auto = worker === 'DELIVERED' ? 'SENT' : worker === 'NOT_SENT' && attempts < MAX_ATTEMPTS ? 'RETRY' : 'FAILED'
  if (actor === 'A') a = 'IDLE'
  else b = 'IDLE'
}

export function crash (actor: Actor) {
  if (actor === 'MANUAL') person = 'IDLE'
  else if (actor === 'A') a = 'IDLE'
  else b = 'IDLE'
}

/** El envío automático no puede llegarle dos veces al cliente. */
export const autoAtMostOnce = () => autoMails <= 1
/** Un proceso solo envía si la fila está en curso y es suya. */
export const oneAutomaticAtATime = () => a === 'IDLE' || b === 'IDLE'
export const attemptsAreBounded = () => attempts <= MAX_ATTEMPTS
/** «Enviado» solo se afirma si el correo salió; «se reintentará», solo si no salió. */
export const sentMeansDelivered = () => (auto !== 'SENT' || autoMails === 1) && (manual !== 'SENT' || manualMails === 1)
export const retryMeansNothingLeft = () => auto !== 'RETRY' || autoMails === 0
/** Con el correo a mano ya salido (y no registrado como fallo) no se abre otro automático. */
export const neverOpensOverManual = () => !openedOverManual
/** Una contingencia enviada antes de validarse no cuenta como entrega de la validación: el automático no se descarta por ella. */
export const skippedOnlyIfValidatedCopy = () => auto !== 'SKIPPED' || manualValidated
