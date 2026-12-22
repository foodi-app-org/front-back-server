/**
 * Invitación de UN empleado (correo o WhatsApp): invitar, reenviar, revocar y aceptar, intercalados.
 *
 * Transcrito (el módulo no tiene dominio puro importable: el token usa node:crypto y todo lo demás vive junto a
 * Sequelize): `EmployeesService.invite/resend/revokeInvitation/issueAndDeliver/revokePending`
 * (employees/application/employees.service.ts) e `InvitationAcceptanceService.accept/assertUsable/activate`
 * (employees/application/invitation-acceptance.service.ts).
 * Ninguno de esos casos de uso abre una transacción: cada acción del modelo es UNA sentencia (o lectura) del código
 * real, y entre dos acciones puede intervenir cualquier otra petición. El envío por WhatsApp o correo es una espera
 * externa entre `create` y la actualización final del estado.
 *
 * Cotas: un empleado, dos invitaciones (i1 se crea antes que i2), dos envíos concurrentes, una aceptación y una
 * revocación; el WhatsApp del remitente puede desconectarse en cualquier momento.
 * Fuera del modelo: vencimiento, límites por hora, cuentas y contraseñas, suspensión y retiro de empleados activos,
 * índices públicos (`pending_invitations`, `store_memberships`).
 * Fuera del modelo (FV-07): el orden entre invitaciones es el de creación (i1 antes que i2). El código lo decide por
 * `createdAt` y, en un empate de milisegundo, por `idInvitation`; relojes desfasados entre procesos pueden elegir
 * otro sobreviviente, y sin un índice único parcial dos enlaces vivos siguen siendo posibles entre sentencias.
 * Fuera del modelo (H1/H7): una escritura que lanza a mitad de `activate` (el código libera el reclamo y relanza; si
 * tampoco puede liberarlo, el reintento de la misma cuenta completa el consumo del token).
 */
type Employee = 'NONE' | 'INVITED' | 'ACTIVE' | 'REVOKED'
type Invitation = 'NONE' | 'PENDING' | 'SENT' | 'FAILED' | 'ACCEPTED' | 'REVOKED'
type Slot = 0 | 1 | 2
type Sender = 'a' | 'b'
type SendStep = 'IDLE' | 'READ' | 'MARKED' | 'CLEARED' | 'CREATED' | 'SENDING'

/** Correcciones FV-04…FV-07 (ver docs/audits/FORMAL-VERIFICATION-TLA.md). En `false` el modelo reproduce el código anterior. */
const SENDER_BEFORE_EMPLOYEE = true // FV-04: el remitente se resuelve antes de tocar al empleado
const DELIVERY_STATUS_CAS = true // FV-05: el resultado del envío solo se escribe sobre una invitación aún PENDING
const EMPLOYEE_STATUS_CAS = true // FV-06: aceptar y revocar cambian al empleado solo si sigue INVITED
const REVOKE_OLDER_AFTER_CREATE = true // FV-07: tras crear la invitación se revocan las anteriores aún vivas
const INVITE_MARK_CAS = true // H2: `invite` marca INVITED solo si el empleado sigue INVITED o REVOKED
const SKIP_DEAD_SEND = true // H3: una invitación que ya no está PENDING tras crearla no se entrega al proveedor
const RESUME_ACCEPTANCE = true // H7: el reintento de la misma cuenta completa el consumo si el empleado está ACTIVE y el enlace vivo
const KEEP_CLAIM_WHEN_RESUMED = true // H9: si un reintento completó la aceptación sobre este reclamo, `activate` no lo libera
const RECHECK_EMPLOYEE_BEFORE_SEND = true // H6: tras crearla se relee al empleado; si ya no está INVITED se retira y no se envía

let employee: Employee = 'NONE'
let inv1: Invitation = 'NONE'
let inv2: Invitation = 'NONE'
let senderReady = true

let stepA: SendStep = 'IDLE'
let slotA: Slot = 0
let stepB: SendStep = 'IDLE'
let slotB: Slot = 0
/** El envío viene de `invite` con el remitente ya resuelto (FV-04): `issueAndDeliver` no lo vuelve a consultar. */
let routedA = false
let routedB = false
let acceptStep: 'IDLE' | 'LOADED' | 'CONSUMED' = 'IDLE'
let acceptSlot: Slot = 0
let revokeStep: 'IDLE' | 'CHECKED' | 'CLEARED' = 'IDLE'

/** Historia: invitaciones que alguna vez quedaron revocadas o aceptadas, y revocación confirmada al administrador. */
let revoked1 = false
let revoked2 = false
let accepted1 = false
let accepted2 = false
let revokeConfirmed = false
/** El invitado recibió éxito al aceptar. */
let acceptConfirmed = false
/** Un reintento (`resume`) consumió un token sobre el reclamo de la aceptación en curso (mismo `acceptedAt`). */
let resumedOnClaim = false
/** Se llamó al proveedor con un enlace que ya no estaba PENDING, o para un empleado que ya no estaba INVITED, al decidir el envío. */
let deadLinkSent = false

const live = (status: Invitation): boolean => status === 'PENDING' || status === 'SENT' || status === 'FAILED'
const get = (slot: Slot): Invitation => slot === 1 ? inv1 : slot === 2 ? inv2 : 'NONE'
const set = (slot: Slot, status: Invitation): void => {
  if (slot === 1) { inv1 = status; if (status === 'REVOKED') revoked1 = true; if (status === 'ACCEPTED') accepted1 = true }
  if (slot === 2) { inv2 = status; if (status === 'REVOKED') revoked2 = true; if (status === 'ACCEPTED') accepted2 = true }
}
/** `revokePending`: una sola sentencia UPDATE sobre todas las invitaciones vivas del empleado. */
const revokePending = (): void => { if (live(inv1)) set(1, 'REVOKED'); if (live(inv2)) set(2, 'REVOKED') }
const stepOf = (who: Sender): SendStep => who === 'a' ? stepA : stepB
const slotOf = (who: Sender): Slot => who === 'a' ? slotA : slotB
const move = (who: Sender, step: SendStep, slot: Slot): void => { if (who === 'a') { stepA = step; slotA = slot } else { stepB = step; slotB = slot } }

/**
 * `invite` (empleado nuevo o revocado) o `resend` (empleado INVITED): lectura del empleado y validaciones. La marca
 * de `invite` es otra sentencia (`sendMark`): entre ambas puede colarse cualquier petición.
 */
export function sendStart (who: Sender) {
  if (stepOf(who) !== 'IDLE') return
  if (employee === 'ACTIVE') return // EMPLOYEE_ALREADY_ACTIVE
  if (employee !== 'INVITED') {
    if (SENDER_BEFORE_EMPLOYEE && !senderReady) return // SENDER_NOT_AVAILABLE antes de crear o cambiar al empleado
    if (SENDER_BEFORE_EMPLOYEE) { if (who === 'a') routedA = true; else routedB = true }
    move(who, 'READ', 0)
    return
  }
  move(who, 'MARKED', 0)
}

/**
 * `invite`, escritura: `employees.create` o UPDATE a INVITED. Antes: `employee.update` sin condición.
 * Corregido (H2): UPDATE … WHERE status IN (INVITED, REVOKED); si el invitado ya aceptó, falla.
 */
export function sendMark (who: Sender) {
  if (stepOf(who) !== 'READ') return
  if (INVITE_MARK_CAS && employee === 'ACTIVE') { // EMPLOYEE_ALREADY_ACTIVE
    if (who === 'a') routedA = false; else routedB = false
    move(who, 'IDLE', 0)
    return
  }
  employee = 'INVITED'
  revokeConfirmed = false
  move(who, 'MARKED', 0)
}

/** `issueAndDeliver`: resuelve el remitente y revoca las invitaciones vivas. */
export function sendPrepare (who: Sender) {
  if (stepOf(who) !== 'MARKED') return
  const routed = who === 'a' ? routedA : routedB
  if (who === 'a') routedA = false; else routedB = false
  // Si el WhatsApp se cae después de resolverlo, el envío falla más adelante y la invitación queda FAILED.
  if (!routed && !senderReady) { move(who, 'IDLE', 0); return } // SENDER_NOT_AVAILABLE
  revokePending()
  move(who, 'CLEARED', 0)
}

/** `invitations.create({ status: PENDING })` con un token nuevo. */
export function sendCreate (who: Sender) {
  if (stepOf(who) !== 'CLEARED') return
  const slot: Slot = inv1 === 'NONE' ? 1 : inv2 === 'NONE' ? 2 : 0
  if (slot === 0) return // cota: dos invitaciones
  set(slot, 'PENDING')
  move(who, 'CREATED', slot)
}

/**
 * `issueAndDeliver` tras el INSERT (sentencias aparte): revoca las anteriores aún vivas, se retira si hay una más
 * nueva viva y relee la suya. H3: si ya no está PENDING, no se llama al proveedor.
 */
export function sendSupersede (who: Sender) {
  if (stepOf(who) !== 'CREATED') return
  const slot = slotOf(who)
  if (REVOKE_OLDER_AFTER_CREATE) {
    // FV-07: i1 siempre es anterior a i2; quien crea i2 revoca i1 si sigue viva, y quien creó i1 se retira ante i2 viva.
    if (slot === 2 && live(inv1)) set(1, 'REVOKED')
    if (slot === 1 && live(inv2) && inv1 === 'PENDING') set(1, 'REVOKED')
  }
  // H6: el empleado se leyó antes de estas escrituras; pudo aceptar el enlace anterior o ser revocado.
  // ACTIVE sin invitación aceptada es una aceptación en curso (reclamó al empleado y aún no consumió el token): si
  // falla vuelve a INVITED y necesita este enlace, así que no cuenta como «ya no invitado».
  const gone = employee !== 'INVITED' && !(employee === 'ACTIVE' && inv1 !== 'ACCEPTED' && inv2 !== 'ACCEPTED')
  if (RECHECK_EMPLOYEE_BEFORE_SEND && gone && get(slot) === 'PENDING') set(slot, 'REVOKED')
  if (get(slot) !== 'PENDING') {
    if (SKIP_DEAD_SEND) { move(who, 'IDLE', 0); return }
    deadLinkSent = true
  }
  if (gone) deadLinkSent = true
  move(who, 'SENDING', slot)
}

/** Vuelve la respuesta del proveedor (WhatsApp o correo): `invitation.update({ status: SENT | FAILED })`. */
export function sendFinish (who: Sender, delivered: boolean) {
  if (stepOf(who) !== 'SENDING') return
  const slot = slotOf(who)
  if (!DELIVERY_STATUS_CAS || get(slot) === 'PENDING') set(slot, delivered ? 'SENT' : 'FAILED')
  move(who, 'IDLE', 0)
}

/** `accept`: carga invitación y empleado y comprueba `assertUsable`. */
export function acceptLoad (slot: 1 | 2) {
  if (acceptStep !== 'IDLE' || acceptConfirmed) return
  if (!live(get(slot)) || employee !== 'INVITED') return // INVITATION_INVALID / ALREADY_USED
  acceptStep = 'LOADED'
  acceptSlot = slot
}

/**
 * `activate`, primera escritura. Antes: consumir el token (UPDATE … WHERE status vivo).
 * Corregido (FV-06): reclamar al empleado (UPDATE … WHERE status = INVITED).
 */
export function acceptFirstWrite () {
  if (acceptStep !== 'LOADED') return
  if (EMPLOYEE_STATUS_CAS) {
    if (employee !== 'INVITED') { acceptStep = 'IDLE'; acceptSlot = 0; return } // INVITATION_ALREADY_USED
    employee = 'ACTIVE'
  } else {
    if (!live(get(acceptSlot))) { acceptStep = 'IDLE'; acceptSlot = 0; return } // INVITATION_ALREADY_USED
    set(acceptSlot, 'ACCEPTED')
  }
  acceptStep = 'CONSUMED'
}

/**
 * `activate`, segunda escritura. Antes: `employee.update({ status: ACTIVE })` sin condición.
 * Corregido (FV-06): consumir el token; si ya no está vivo, el empleado vuelve a INVITED y la aceptación falla.
 */
export function acceptSecondWrite () {
  if (acceptStep !== 'CONSUMED') return
  if (EMPLOYEE_STATUS_CAS) {
    if (live(get(acceptSlot))) { set(acceptSlot, 'ACCEPTED'); acceptConfirmed = true }
    // H9: un reintento de la misma cuenta ya completó la aceptación sobre este reclamo: no se libera y es éxito.
    else if (KEEP_CLAIM_WHEN_RESUMED && resumedOnClaim) acceptConfirmed = true
    else if (employee === 'ACTIVE') employee = 'INVITED'
  } else {
    employee = 'ACTIVE'
    acceptConfirmed = true
  }
  acceptStep = 'IDLE'
  acceptSlot = 0
  resumedOnClaim = false
}

/**
 * `accept`/`acceptForAccount`, reintento idempotente de la MISMA cuenta (`resume`, H7): con el empleado ACTIVE y el
 * enlace vivo consume el token y responde éxito. Puede ocurrir mientras otra petición de esa cuenta está entre el
 * reclamo y el consumo (doble envío); el modelo tiene un solo invitado, así que la cuenta siempre coincide.
 */
export function acceptRetry (slot: 1 | 2) {
  if (!RESUME_ACCEPTANCE || !EMPLOYEE_STATUS_CAS) return
  if (employee !== 'ACTIVE' || !live(get(slot))) return
  set(slot, 'ACCEPTED')
  if (acceptStep === 'CONSUMED') resumedOnClaim = true
  acceptConfirmed = true
}

/** `revokeInvitation`: lee al empleado y exige INVITED. */
export function revokeCheck () {
  if (revokeStep !== 'IDLE' || employee !== 'INVITED') return
  revokeStep = 'CHECKED'
}

/** `revokeInvitation`: `revokePending`. */
export function revokeClear () {
  if (revokeStep !== 'CHECKED') return
  if (EMPLOYEE_STATUS_CAS) {
    // Corregido: primero el empleado (INVITED → REVOKED, condicionado); si ya no está INVITED la revocación falla.
    if (employee !== 'INVITED') { revokeStep = 'IDLE'; return } // EMPLOYEE_ALREADY_ACTIVE
    employee = 'REVOKED'
    revokeConfirmed = true // la revocación ya es un hecho: lo que sigue (cerrar enlaces, responder) no la condiciona
  }
  revokePending()
  revokeStep = 'CLEARED'
}

/** `revokeInvitation`: `employee.update({ status: REVOKED })` y respuesta `true` al administrador. */
export function revokeFinish () {
  if (revokeStep !== 'CLEARED') return
  if (!EMPLOYEE_STATUS_CAS) { employee = 'REVOKED'; revokeConfirmed = true }
  revokeStep = 'IDLE'
}

/** El WhatsApp del remitente se desconecta o vuelve. */
export function toggleSender () { senderReady = !senderReady }

const usable = (status: Invitation): boolean => live(status) && employee === 'INVITED'
const quiet = (): boolean => stepA === 'IDLE' && stepB === 'IDLE' && acceptStep === 'IDLE' && revokeStep === 'IDLE'

/** FV-05: una invitación revocada nunca vuelve a servir para entrar. */
export const revokedInvitationNeverUsable = () => !(revoked1 && usable(inv1)) && !(revoked2 && usable(inv2))
/** FV-05: una invitación aceptada conserva ese estado (historial y reintento idempotente). */
export const acceptedInvitationStaysAccepted = () => (!accepted1 || inv1 === 'ACCEPTED' || inv1 === 'REVOKED') && (!accepted2 || inv2 === 'ACCEPTED' || inv2 === 'REVOKED')
/** FV-04: sin operaciones en curso, un empleado «invitado» tiene una invitación vigente. */
export const invitedEmployeeHasInvitation = () => !quiet() || employee !== 'INVITED' || live(inv1) || live(inv2)
/** FV-06: una revocación confirmada al administrador es definitiva: el empleado no queda activo. */
export const confirmedRevocationIsFinal = () => !revokeConfirmed || employee !== 'ACTIVE' || acceptStep === 'CONSUMED'
/**
 * Ventana que el modelo deja a la vista: con el código corregido, una aceptación que reclamó al empleado con un
 * enlace ya revocado lo tiene ACTIVE hasta su segunda escritura, que lo devuelve a INVITED. Nunca queda así al terminar.
 */
export const claimIsUndoneWhenTheLinkIsDead = () => !EMPLOYEE_STATUS_CAS || acceptStep !== 'IDLE' || employee !== 'ACTIVE' || accepted1 || accepted2
/** FV-06: a quien se le confirmó la aceptación queda activo (nadie lo revoca por una carrera sin que falle una de las dos). */
export const confirmedAcceptanceIsActive = () => !acceptConfirmed || employee === 'ACTIVE'
/** FV-07: sin operaciones en curso, a lo sumo un enlace vigente por empleado. */
export const singleLiveInvitation = () => !quiet() || !(usable(inv1) && usable(inv2))
/** Un empleado activo llegó por una invitación aceptada. */
export const activeEmployeeAcceptedAnInvitation = () => acceptStep !== 'IDLE' || employee !== 'ACTIVE' || accepted1 || accepted2
/** H3/H6: nunca se entrega al proveedor un enlace que ya estaba revocado, reemplazado o aceptado, ni el de un empleado que ya no está invitado, al decidir el envío. */
export const deadLinkIsNeverSent = () => !deadLinkSent
