/**
 * Avisos de seguimiento por WhatsApp: movimiento del tablero, «No avisar», reclamo, envío y caídas.
 *
 * Transcrito: `recordStageChange` (order_notifications: aviso en la transacción del movimiento, retira el pendiente),
 * `claim` / `complete` / `cancel` / `sweep` (sequelize-order-notifications.repository) y `dispatchDue`.
 * `move` = movimiento + intención, atómicos; `claim` = revalida la etapa y pasa a SENDING en una transacción;
 * `deliver` = WhatsApp recibe el mensaje; `complete` = se guarda el resultado; `crash` = el proceso muere entre medio;
 * `sweep` = al volver, un SENDING huérfano queda sin confirmar.
 *
 * Cotas: un pedido, dos movimientos (dos avisos), dos envíos rechazados con certeza, dos caídas.
 * Fuera del modelo: el reloj (margen, caducidad), avisos manuales, ajustes, contacto y varios comercios.
 */
type Status = 'NONE' | 'PENDING' | 'SENDING' | 'SENT' | 'OBSOLETE' | 'SKIPPED' | 'UNCONFIRMED'
type Notice = 'n1' | 'n2'
const MAX_REJECTED = 2
const MAX_CRASHES = 2

/** Movimientos confirmados: el aviso n corresponde al movimiento n y solo es cierto mientras sea el último. */
let moves = 0
let status1: Status = 'NONE'
let status2: Status = 'NONE'
/** Mensajes que WhatsApp recibió por cada aviso. */
let delivered1 = 0
let delivered2 = 0
/** Aviso que el proceso vivo tiene en la mano (memoria) y si ya lo entregó. */
let held: 'NONE' | Notice = 'NONE'
let handed = false
/** El aviso reclamado era el del último movimiento. */
let claimedStale = false
/** «No avisar» respondió que sí. */
let cancelled1 = false
let cancelled2 = false
let rejected = 0
let crashes = 0

const statusOf = (notice: Notice): Status => notice === 'n1' ? status1 : status2
const setStatus = (notice: Notice, status: Status): void => { if (notice === 'n1') status1 = status; else status2 = status }
const moveOf = (notice: Notice): number => notice === 'n1' ? 1 : 2

/** Movimiento e intención se confirman juntos; el aviso pendiente anterior deja de ser cierto. */
export function move () {
  if (moves >= 2) return
  if (moves === 1 && status1 === 'PENDING') status1 = 'OBSOLETE'
  moves += 1
  if (moves === 1) status1 = 'PENDING'
  else status2 = 'PENDING'
}

export function cancel (notice: Notice) {
  if (statusOf(notice) !== 'PENDING') return
  setStatus(notice, 'SKIPPED')
  if (notice === 'n1') cancelled1 = true
  else cancelled2 = true
}

/**
 * Reclamo con el pedido bloqueado: revalida la etapa y que no haya otro envío del pedido en curso.
 * @fair
 */
export function claim (notice: Notice) {
  if (held !== 'NONE' || statusOf(notice) !== 'PENDING') return
  if (status1 === 'SENDING' || status2 === 'SENDING') return
  if (moveOf(notice) !== moves) { setStatus(notice, 'OBSOLETE'); return }
  setStatus(notice, 'SENDING')
  if (moveOf(notice) !== moves) claimedStale = true
  held = notice
  handed = false
}

/** @fair */
export function deliver () {
  if (held === 'NONE' || handed) return
  if (held === 'n1') delivered1 += 1
  else delivered2 += 1
  handed = true
}

/** WhatsApp responde con certeza que no salió: vuelve a la cola. */
export function reject () {
  if (held === 'NONE' || handed || rejected >= MAX_REJECTED) return
  rejected += 1
  setStatus(held, 'PENDING')
  held = 'NONE'
}

/** @fair */
export function complete () {
  if (held === 'NONE' || !handed) return
  setStatus(held, 'SENT')
  held = 'NONE'
  handed = false
}

/** El proceso muere: olvida lo que tenía en la mano; la base conserva SENDING. */
export function crash () {
  if (held === 'NONE' || crashes >= MAX_CRASHES) return
  crashes += 1
  held = 'NONE'
  handed = false
}

/**
 * SENDING sin nadie que lo tenga, vencido el plazo: nunca vuelve a PENDING.
 * @fair
 */
export function sweep (notice: Notice) {
  if (statusOf(notice) !== 'SENDING' || held === notice) return
  setStatus(notice, 'UNCONFIRMED')
}

/** Cada transición llega como mucho una vez al cliente, con caídas y reintentos. */
export const deliveredAtMostOnce = () => delivered1 <= 1 && delivered2 <= 1
/** Nunca se reclama un aviso cuya etapa ya no es la del pedido. */
export const neverClaimsStale = () => !claimedStale
/** Si «No avisar» respondió que sí, no llegó nada por ese cambio. */
export const cancelledIsNeverDelivered = () => (!cancelled1 || delivered1 === 0) && (!cancelled2 || delivered2 === 0)
/** «Enviado» solo si WhatsApp lo recibió. */
export const sentMeansDelivered = () => (status1 !== 'SENT' || delivered1 === 1) && (status2 !== 'SENT' || delivered2 === 1)
/** Un pedido no tiene dos envíos en curso. */
export const oneInFlight = () => !(status1 === 'SENDING' && status2 === 'SENDING')
/** Lo entregado nunca se declara como no enviado. */
export const deliveredIsNeverDenied = () =>
  (delivered1 === 0 || status1 === 'SENDING' || status1 === 'SENT' || status1 === 'UNCONFIRMED') &&
  (delivered2 === 0 || status2 === 'SENDING' || status2 === 'SENT' || status2 === 'UNCONFIRMED')

const open = (status: Status): boolean => status === 'PENDING' || status === 'SENDING'
/**
 * Ningún aviso queda abierto para siempre.
 * @eventually
 */
export const everyNoticeEnds = () => !open(status1) && !open(status2)
