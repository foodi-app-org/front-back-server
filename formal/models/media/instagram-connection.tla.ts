/**
 * Conexión de una galería externa (Instagram): autorización, renovación del token, revocación y desconexión a la vez.
 *
 * Transcrito de `media-sources.service.ts`, `instagram-broker.authorizer.ts` y `sequelize-media-connection.repository.ts`:
 * `complete` consume la transacción de forma síncrona (la borra del mapa) antes de su primer `await`; `save` = la fila
 * nueva con un `connectionId` nuevo; `startCall`/`endCall` parten cada operación alrededor de la llamada a Meta; las
 * escrituras tardías (token renovado, revocación) son `update … where connectionId = <el leído al empezar>`.
 *
 * Cotas: un comercio, dos autorizaciones, dos pestañas que entregan el mismo resultado, una renovación y una revocación en curso.
 * Fuera del modelo: caducidad por tiempo, cifrado, cachés en memoria, cupo de descargas y otros comercios (tabla por
 * comercio; se cubren con pruebas de integración).
 */
type Tab = 't1' | 't2'
type Tx = 1 | 2
type Call = 'REFRESH' | 'REVOKED'

/** Transacciones autorizadas que siguen esperando su resultado. */
let pending1 = true
let pending2 = true
/** Transacción que cada pestaña consumió y todavía no guarda (0 = ninguna). */
let saving1: 0 | 1 | 2 = 0
let saving2: 0 | 1 | 2 = 0
/** Veces que se guardó cada autorización. */
let saves1 = 0
let saves2 = 0
/** Fila guardada: conexión (0 = desconectado), dueña del token y marca de acceso retirado. */
let row: 0 | 1 | 2 = 0
let token: 0 | 1 | 2 = 0
let revoked = false
/** Conexión para la que Meta respondió de verdad que el acceso se retiró. */
let revokedByMeta1 = false
let revokedByMeta2 = false
/** Conexión leída al empezar cada llamada (0 = no hay llamada en curso). */
let refreshing: 0 | 1 | 2 = 0
let checking: 0 | 1 | 2 = 0

/** Una pestaña entrega el resultado: solo la primera encuentra la transacción. */
export function complete (tab: Tab, tx: Tx) {
  if ((tab === 't1' ? saving1 : saving2) !== 0) return
  if (!(tx === 1 ? pending1 : pending2)) return
  if (tx === 1) pending1 = false
  else pending2 = false
  if (tab === 't1') saving1 = tx
  else saving2 = tx
}

/** Meta devolvió la cuenta y la fila reemplaza a la anterior. */
export function save (tab: Tab) {
  const tx = tab === 't1' ? saving1 : saving2
  if (tx === 0) return
  row = tx
  token = tx
  revoked = false
  if (tx === 1) saves1 += 1
  else saves2 += 1
  if (tab === 't1') saving1 = 0
  else saving2 = 0
}

export function disconnect () {
  if (row === 0) return
  row = 0
  token = 0
  revoked = false
}

/** Lee la fila y llama a Meta: para renovar el token o para consultar publicaciones. */
export function startCall (call: Call) {
  if (row === 0 || revoked) return
  if (call === 'REFRESH' && refreshing === 0) refreshing = row
  if (call === 'REVOKED' && checking === 0) checking = row
}

/** Respuesta tardía: solo escribe si la conexión sigue siendo la que se leyó. */
export function endCall (call: Call) {
  const read = call === 'REFRESH' ? refreshing : checking
  if (read === 0) return
  if (call === 'REFRESH') {
    if (row === read) token = read
    refreshing = 0
  } else {
    if (read === 1) revokedByMeta1 = true
    else revokedByMeta2 = true
    if (row === read) revoked = true
    checking = 0
  }
}

/** Cada autorización se guarda como mucho una vez, aunque dos pestañas entreguen el resultado. */
export const authorizationUsedOnce = () => saves1 <= 1 && saves2 <= 1
/** Desconectar borra el token y ninguna respuesta tardía lo devuelve. */
export const noTokenWithoutConnection = () => row !== 0 || (token === 0 && !revoked)
/** El token guardado siempre es de la cuenta conectada, nunca de la anterior. */
export const tokenBelongsToConnection = () => token === row
/** Una cuenta recién conectada no aparece retirada por la respuesta de otra. */
export const revocationBelongsToConnection = () => !revoked || (row === 1 ? revokedByMeta1 : revokedByMeta2)
