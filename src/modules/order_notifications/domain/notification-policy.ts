/**
 * Política de avisos de seguimiento: cuándo corresponde avisar y qué hacer con cada resultado.
 * Pura y única fuente de estas reglas; el cliente solo las muestra.
 */
export type NotificationOrigin = 'AUTO' | 'MANUAL'

export type NotificationStatus =
  | 'PENDING'
  /** Entregado al servicio de WhatsApp: su resultado aún no se conoce. */
  | 'SENDING'
  /** Aceptado por WhatsApp. No implica entrega ni lectura: el proveedor no lo informa aquí. */
  | 'SENT'
  /** Pudo haberse enviado: nunca se reenvía solo. */
  | 'UNCONFIRMED'
  | 'FAILED'
  /** No correspondía enviarlo (decisión de una persona, ajustes o contacto). */
  | 'SKIPPED'
  /** Dejó de ser cierto antes de salir. */
  | 'OBSOLETE'

export type NotificationReason =
  | 'NO_CLIENT' | 'NO_PHONE' | 'INVALID_PHONE' | 'OPTED_OUT'
  | 'USER' | 'SETTINGS_OFF' | 'REPLACED' | 'CHANNEL_LOCKED'
  | 'MOVED' | 'EXPIRED' | 'ORDER_CLOSED'
  | 'NOT_CONNECTED' | 'SERVICE_DOWN'
  /** Ya no se produce: solo existe en filas guardadas cuando había cupo por hora. */
  | 'RATE_LIMITED'
  | 'NOT_ON_WHATSAPP' | 'REJECTED' | 'NO_CONFIRMATION' | 'INTERRUPTED'

export type ContactIssue = Extract<NotificationReason, 'NO_CLIENT' | 'NO_PHONE' | 'INVALID_PHONE' | 'OPTED_OUT'>

/** Margen para evitar un aviso concreto y para que varios movimientos seguidos produzcan uno solo. */
export const GRACE_MS = 5_000
/** Pasado este tiempo, el aviso ya no informa: confunde. */
export const EXPIRES_MS = 60 * 60_000
/**
 * Un SENDING más viejo quedó huérfano. Debe superar la espera máxima de un envío: 120 s por defecto,
 * configurable con WHATSAPP_SEND_TIMEOUT_MS.
 */
export const SENDING_LEASE_MS = 180_000
export const MAX_ATTEMPTS = 5
/** Canal caído: se vuelve a mirar sin gastar intentos (EXPIRES_MS le pone fin). Seguido al principio: suele ser una reconexión. */
export const channelRetryMs = (ageMs: number): number => ageMs < 60_000 ? 3_000 : 10_000
/** Hay otro envío del mismo pedido en curso. */
export const BUSY_RETRY_MS = 30_000
/** Fallo inesperado con un aviso concreto: espera él, no la cola. */
export const ITEM_ERROR_RETRY_MS = 60_000

/** Falló la pasada completa de un comercio (canal o base): espera creciente, de 5 s a 5 min. */
export const passRetryMs = (failures: number): number => Math.min(5_000 * 2 ** (failures - 1), 5 * 60_000)

export type Decision =
  | { action: 'SEND' }
  | { action: 'SKIP', reason: ContactIssue }
  /** Nada que avisar ni que registrar. */
  | { action: 'NONE' }

/** Entrada a una etapa: global y etapa activas. Un aviso MANUAL no depende de ellas, sí del contacto. */
export function decide (input: { origin: NotificationOrigin, automationEnabled: boolean, stageEnabled: boolean, contactIssue: ContactIssue | null }): Decision {
  if (input.origin === 'AUTO' && !(input.automationEnabled && input.stageEnabled)) return { action: 'NONE' }

  return input.contactIssue ? { action: 'SKIP', reason: input.contactIssue } : { action: 'SEND' }
}

/** Último control antes de enviar, sobre el estado confirmado del pedido. Null: se puede enviar. */
export function staleness (input: {
  origin: NotificationOrigin, automationEnabled: boolean, stageEnabled: boolean
  stageId: string, currentStageId: string | null, orderClosed: boolean, ageMs: number
}): { status: 'OBSOLETE' | 'SKIPPED', reason: NotificationReason } | null {
  if (input.orderClosed) return { status: 'OBSOLETE', reason: 'ORDER_CLOSED' }
  if (input.currentStageId !== input.stageId) return { status: 'OBSOLETE', reason: 'MOVED' }
  if (input.ageMs > EXPIRES_MS) return { status: 'OBSOLETE', reason: 'EXPIRED' }
  if (input.origin === 'AUTO' && !(input.automationEnabled && input.stageEnabled)) return { status: 'SKIPPED', reason: 'SETTINGS_OFF' }

  return null
}

/** Resultados del servicio (whatsapp-gateway.port). */
export type DeliveryResult = 'OK' | 'SERVICE_UNAVAILABLE' | 'SESSION_NOT_READY' | 'NUMBER_NOT_ON_WHATSAPP' | 'INVALID_PHONE' | 'INVALID_INPUT' | 'UNCONFIRMED' | 'UNKNOWN'

export type Outcome =
  | { status: 'SENT', reason: null }
  | { status: 'FAILED' | 'UNCONFIRMED', reason: NotificationReason }
  | { status: 'PENDING', reason: NotificationReason, retryInMs: number }

/**
 * Solo se reintenta lo que con certeza no salió. UNKNOWN y UNCONFIRMED pudieron salir: terminan
 * sin reenvío. `attempts` incluye el intento que produjo este resultado.
 */
export function outcomeOf (result: DeliveryResult, attempts: number): Outcome {
  switch (result) {
    case 'OK': return { status: 'SENT', reason: null }
    case 'NUMBER_NOT_ON_WHATSAPP': return { status: 'FAILED', reason: 'NOT_ON_WHATSAPP' }
    case 'INVALID_PHONE': return { status: 'FAILED', reason: 'INVALID_PHONE' }
    case 'INVALID_INPUT': return { status: 'FAILED', reason: 'REJECTED' }
    case 'SERVICE_UNAVAILABLE':
    case 'SESSION_NOT_READY': {
      const reason: NotificationReason = result === 'SERVICE_UNAVAILABLE' ? 'SERVICE_DOWN' : 'NOT_CONNECTED'

      return attempts >= MAX_ATTEMPTS
        ? { status: 'FAILED', reason }
        : { status: 'PENDING', reason, retryInMs: Math.min(30_000 * 2 ** (attempts - 1), 5 * 60_000) }
    }
    default: return { status: 'UNCONFIRMED', reason: 'NO_CONFIRMATION' }
  }
}
