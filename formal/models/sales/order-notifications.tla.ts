/**
 * Avisos de seguimiento por WhatsApp: movimiento del tablero, «No avisar», apagar y encender, reclamo, envío y caídas.
 *
 * Transcrito: `recordStageChange` (order_notifications: aviso en la transacción del movimiento, retira el pendiente),
 * `claim` / `complete` / `cancel` / `sweep` / `skipPending` / `supersededBy` (sequelize-order-notifications.repository) y `dispatchDue`.
 * `move` = movimiento + intención, atómicos; `claim` = revalida y pasa a SENDING en una transacción;
 * `deliver` = WhatsApp recibe el mensaje; `complete` = se guarda el resultado; `reject` = se guarda que con certeza no salió;
 * `crash` = el proceso muere entre medio; `sweep` = al volver, un SENDING huérfano queda sin confirmar.
 *
 * El pedido va A → B → A: como en el código, la etapa se compara por su id, así que el primer aviso y el tercero
 * coinciden en etapa y solo el historial (`supersededBy`) los distingue.
 *
 * Cotas: un pedido, tres movimientos (tres avisos), dos envíos rechazados con certeza, dos caídas, un apagado y un encendido.
 * Fuera del modelo: el reloj (margen, caducidad), avisos manuales, contacto y varios comercios.
 */
type Status = 'NONE' | 'PENDING' | 'SENDING' | 'SENT' | 'OBSOLETE' | 'SKIPPED' | 'UNCONFIRMED'
type Notice = 'n1' | 'n2' | 'n3'
const MAX_MOVES = 3
const MAX_REJECTED = 2
const MAX_CRASHES = 2

/** Movimientos confirmados: el aviso n corresponde al movimiento n y solo es cierto mientras sea el último. */
let moves = 0
let status1: Status = 'NONE'
let status2: Status = 'NONE'
let status3: Status = 'NONE'
/** Mensajes que WhatsApp recibió por cada aviso. */
let delivered1 = 0
let delivered2 = 0
let delivered3 = 0
/** Aviso que el proceso vivo tiene en la mano (memoria) y si ya lo entregó. */
let held: 'NONE' | Notice = 'NONE'
let handed = false
/** Interruptor (general o de la etapa): nunca apagado, apagado, vuelto a encender. */
let automation: 'ON' | 'OFF' | 'ON_AGAIN' = 'ON'
/** Movimientos que había al apagar: sus avisos ya no corresponden. */
let movesAtOff = 0
/** Aviso en envío marcado al apagar (reason = SETTINGS_OFF). */
let marked: 'NONE' | Notice = 'NONE'
/** Se reclamó un aviso que no era el del último movimiento. */
let claimedStale = false
/** Se reclamó un aviso anterior al apagado. */
let claimedSwitchedOff = false
/** «No avisar» respondió que sí. */
let cancelled1 = false
let cancelled2 = false
let cancelled3 = false
let rejected = 0
let crashes = 0

const statusOf = (notice: Notice): Status => notice === 'n1' ? status1 : notice === 'n2' ? status2 : status3
const setStatus = (notice: Notice, status: Status): void => {
  if (notice === 'n1') status1 = status
  else if (notice === 'n2') status2 = status
  else status3 = status
}
const moveOf = (notice: Notice): number => notice === 'n1' ? 1 : notice === 'n2' ? 2 : 3
const stageOf = (move: number): 'A' | 'B' => move === 2 ? 'B' : 'A'

/** Movimiento e intención se confirman juntos; el aviso pendiente anterior deja de ser cierto. Apagado, no hay aviso. */
export function move () {
  if (moves >= MAX_MOVES) return
  if (status1 === 'PENDING') status1 = 'OBSOLETE'
  if (status2 === 'PENDING') status2 = 'OBSOLETE'
  moves += 1
  if (automation === 'OFF') return
  if (moves === 1) status1 = 'PENDING'
  else if (moves === 2) status2 = 'PENDING'
  else status3 = 'PENDING'
}

/** Apagar: lo pendiente se descarta y lo que está en envío queda marcado, en una sentencia. */
export function turnOff () {
  if (automation !== 'ON') return
  automation = 'OFF'
  movesAtOff = moves
  if (status1 === 'PENDING') status1 = 'SKIPPED'
  else if (status1 === 'SENDING') marked = 'n1'
  if (status2 === 'PENDING') status2 = 'SKIPPED'
  else if (status2 === 'SENDING') marked = 'n2'
  if (status3 === 'PENDING') status3 = 'SKIPPED'
  else if (status3 === 'SENDING') marked = 'n3'
}

export function turnOn () {
  if (automation === 'OFF') automation = 'ON_AGAIN'
}

export function cancel (notice: Notice) {
  if (statusOf(notice) !== 'PENDING') return
  setStatus(notice, 'SKIPPED')
  if (notice === 'n1') cancelled1 = true
  else if (notice === 'n2') cancelled2 = true
  else cancelled3 = true
}

/**
 * Reclamo con el pedido bloqueado: un solo envío por pedido, misma etapa, automatización encendida y ningún movimiento posterior.
 * @fair
 */
export function claim (notice: Notice) {
  if (held !== 'NONE' || statusOf(notice) !== 'PENDING') return
  if (status1 === 'SENDING' || status2 === 'SENDING' || status3 === 'SENDING') return
  if (stageOf(moveOf(notice)) !== stageOf(moves)) { setStatus(notice, 'OBSOLETE'); return }
  if (automation === 'OFF') { setStatus(notice, 'SKIPPED'); return }
  if (moveOf(notice) < moves) { setStatus(notice, 'OBSOLETE'); return }
  setStatus(notice, 'SENDING')
  if (moveOf(notice) !== moves) claimedStale = true
  if (moveOf(notice) <= movesAtOff) claimedSwitchedOff = true
  held = notice
  handed = false
}

/** @fair */
export function deliver () {
  if (held === 'NONE' || handed) return
  if (held === 'n1') delivered1 += 1
  else if (held === 'n2') delivered2 += 1
  else delivered3 += 1
  handed = true
}

/** WhatsApp responde con certeza que no salió: vuelve a la cola solo si nada lo dejó atrás durante el envío. */
export function reject () {
  if (held === 'NONE' || handed || rejected >= MAX_REJECTED) return
  rejected += 1
  if (moveOf(held) < moves) setStatus(held, 'OBSOLETE')
  else if (marked === held) setStatus(held, 'SKIPPED')
  else setStatus(held, 'PENDING')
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
export const deliveredAtMostOnce = () => delivered1 <= 1 && delivered2 <= 1 && delivered3 <= 1
/** Nunca se reclama un aviso que no es el del último movimiento, aunque el pedido haya vuelto a su etapa. */
export const neverClaimsStale = () => !claimedStale
/** Reactivar los avisos no revive ninguno anterior al apagado. */
export const switchedOffIsNeverClaimed = () => !claimedSwitchedOff
/** Si «No avisar» respondió que sí, no llegó nada por ese cambio. */
export const cancelledIsNeverDelivered = () =>
  (!cancelled1 || delivered1 === 0) && (!cancelled2 || delivered2 === 0) && (!cancelled3 || delivered3 === 0)
/** «Enviado» solo si WhatsApp lo recibió. */
export const sentMeansDelivered = () =>
  (status1 !== 'SENT' || delivered1 === 1) && (status2 !== 'SENT' || delivered2 === 1) && (status3 !== 'SENT' || delivered3 === 1)
/** Un pedido no tiene dos envíos en curso. */
export const oneInFlight = () =>
  !(status1 === 'SENDING' && status2 === 'SENDING') && !(status1 === 'SENDING' && status3 === 'SENDING') && !(status2 === 'SENDING' && status3 === 'SENDING')

const maybeSent = (status: Status): boolean => status === 'SENDING' || status === 'SENT' || status === 'UNCONFIRMED'
/** Lo entregado nunca se declara como no enviado. */
export const deliveredIsNeverDenied = () =>
  (delivered1 === 0 || maybeSent(status1)) && (delivered2 === 0 || maybeSent(status2)) && (delivered3 === 0 || maybeSent(status3))

const open = (status: Status): boolean => status === 'PENDING' || status === 'SENDING'
/**
 * Ningún aviso queda abierto para siempre.
 * @eventually
 */
export const everyNoticeEnds = () => !open(status1) && !open(status2) && !open(status3)
