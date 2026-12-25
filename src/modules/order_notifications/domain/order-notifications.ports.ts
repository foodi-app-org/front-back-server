import type {
 ContactIssue, NotificationOrigin, NotificationReason, NotificationStatus, Outcome
} from './notification-policy'

export interface OrderNotification {
  id: string
  pCodeRef: string
  fromStatusId: string | null
  toStatusId: string
  stageName: string
  actorId: string
  origin: NotificationOrigin
  status: NotificationStatus
  reason: NotificationReason | null
  attempts: number
  /** Últimos 4 dígitos del número: nunca se guarda completo. */
  recipientTail: string | null
  createdAtMs: number
  /** Cuándo sale (o se reintenta) mientras está PENDING. */
  nextAttemptAtMs: number
  processedAtMs: number | null
}

export interface StageSettings { statusId: string, enabled: boolean, template: string | null }
export interface NotificationSettings {
  /** False hasta que el comercio lo activa por primera vez. */
  configured: boolean
  enabled: boolean
  stages: StageSettings[]
}

export interface Recipient {
  clientId: string | null
  /** Nombre de pila, para el saludo. */
  name: string | null
  fullName: string | null
  /** Número normalizado; null si hay `issue`. */
  phone: string | null
  tail: string | null
  issue: ContactIssue | null
}

/** Pedido tal como está confirmado en la base. */
export interface OrderSnapshot {
  pCodeRef: string
  /** Etapa operativa actual; null si está en una columna financiera. */
  stageId: string | null
  stageName: string | null
  /** Rechazado, o con una cancelación en curso o completada: no se avisa. (La devolución total la informa `isRefunded`.) */
  closed: boolean
  recipient: Recipient
}

export type ClaimResult =
  | { kind: 'SEND', phone: string, message: string, attempts: number, notification: OrderNotification }
  | { kind: 'CLOSED', notification: OrderNotification }
  /** Otro proceso la tomó, o hay otro envío del mismo pedido en curso. */
  | { kind: 'BUSY' }

export interface OrderNotificationsRepository {
  settings (): Promise<NotificationSettings>
  setEnabled (enabled: boolean, actorId: string, firstTime: (stages: Array<{ statusId: string, name: string }>) => StageSettings[]): Promise<void>
  /** Escribe solo los campos presentes: dos ediciones simultáneas no se pisan. `initial` completa una etapa sin guardar. */
  saveStage (change: Pick<StageSettings, 'statusId'> & Partial<StageSettings>, actorId: string, initial?: Omit<StageSettings, 'statusId'>): Promise<void>
  /** Etapas operativas activas, en el orden del tablero. */
  stages (): Promise<Array<{ statusId: string, name: string }>>
  storeName (): Promise<string>
  order (pCodeRef: string): Promise<OrderSnapshot | null>
  setOptOut (clientId: string, optedOut: boolean, actorId: string): Promise<void>

  latest (pCodeRefs: readonly string[]): Promise<OrderNotification[]>
  history (pCodeRef: string, limit: number): Promise<OrderNotification[]>
  one (id: string): Promise<OrderNotification | null>
  byKey (dedupeKey: string): Promise<OrderNotification | null>
  /** El más reciente de la etapa que salió o pudo salir (SENDING, SENT o UNCONFIRMED). */
  lastNotice (pCodeRef: string, stageId: string): Promise<OrderNotification | null>
  /** Registra un aviso manual y retira el automático pendiente del pedido. Null si el pedido ya no está en la etapa; IN_FLIGHT si otro aviso del pedido está saliendo; ALREADY_NOTIFIED si `lastNotice` no es el que la persona vio (`seenNoticeId`: null, no vio ninguno; ausente, no se compara). */
  addManual (input: { dedupeKey: string, pCodeRef: string, stageId: string, stageName: string, actorId: string, message: string, recipientTail: string | null, nowMs: number, seenNoticeId?: string | null }): Promise<OrderNotification | 'IN_FLIGHT' | 'ALREADY_NOTIFIED' | null>
  /** Adelanta a `nowMs` un aviso que sigue en su margen inicial. Un reintento conserva su espera. */
  expedite (id: string, nowMs: number): Promise<OrderNotification | null>
  /** Solo si sigue PENDING. */
  cancel (id: string, nowMs: number): Promise<OrderNotification | null>

  due (nowMs: number, limit: number): Promise<OrderNotification[]>
  nextDueAtMs (): Promise<number | null>
  /** PENDING vencidos → OBSOLETE; SENDING huérfanos → UNCONFIRMED (nunca se reenvían). Devuelve los códigos afectados. */
  sweep (nowMs: number): Promise<string[]>
  /**
   * Canal no disponible: aplaza todo lo que ya tocaba, sin gastar intentos. La espera depende de la edad
   * del más reciente de los aplazados. Devuelve los códigos cuyo motivo cambió.
   */
  deferDue (nowMs: number, retryMs: (ageMs: number) => number, reason: NotificationReason): Promise<string[]>
  /** Aplaza un aviso; sin efecto si ya no está PENDING. */
  defer (id: string, nextAttemptAtMs: number, nowMs: number): Promise<void>
  /** Revalida sobre lo confirmado y pasa a SENDING en la misma transacción. */
  claim (id: string, refunded: boolean, nowMs: number): Promise<ClaimResult>
  /** Guarda el resultado. Un reintento se descarta si el pedido o los ajustes cambiaron durante el envío. */
  complete (id: string, outcome: Outcome, nowMs: number): Promise<OrderNotification | null>
  close (id: string, status: NotificationStatus, reason: NotificationReason, nowMs: number): Promise<void>
  purge (beforeMs: number): Promise<void>
}

export type ChannelState = 'CONNECTED' | 'NO_INTERNET' | 'CONNECTING' | 'DISCONNECTED' | 'NOT_LINKED' | 'UNAVAILABLE' | 'LOCKED'
/** WhatsApp del comercio, detrás del servicio que ya usa el POS. Reemplazable por otro proveedor. */
export interface NotificationChannel {
  state (): Promise<{ state: ChannelState, sessionId: string | null }>
  send (sessionId: string, phone: string, message: string): Promise<import('./notification-policy').DeliveryResult>
}
