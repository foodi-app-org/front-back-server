import type { FiscalDocumentType } from './fiscal-document'

/**
 * Estado de transmisión de un documento ya numerado y firmado. Es independiente del estado comercial, de pago,
 * contable y de entrega: un rechazo de la DIAN no altera la venta.
 *
 * READY      → firmado, por transmitir.
 * SENDING    → una pasada lo tomó (arrendamiento con vencimiento).
 * UNCERTAIN  → se envió y no se conoce el resultado: antes de reenviar se consulta a la DIAN.
 * ACCEPTED   → la DIAN lo validó. Final.
 * REJECTED   → la DIAN lo rechazó. Final para este consecutivo: se corrige con un documento nuevo.
 */
export const DOCUMENT_STATUSES = ['READY', 'SENDING', 'UNCERTAIN', 'ACCEPTED', 'REJECTED'] as const
export type DocumentStatus = typeof DOCUMENT_STATUSES[number]

const NEXT: Readonly<Record<DocumentStatus, readonly DocumentStatus[]>> = {
  READY: ['SENDING'],
  SENDING: ['READY', 'UNCERTAIN', 'ACCEPTED', 'REJECTED'],
  // REJECTED: una persona cierra un número que la DIAN ya tiene con otro código.
  UNCERTAIN: ['SENDING', 'REJECTED'],
  ACCEPTED: [],
  REJECTED: []
}

export const canMove = (from: DocumentStatus, to: DocumentStatus): boolean => NEXT[from].includes(to)

export type Outcome =
  | { kind: 'ACCEPTED' }
  | { kind: 'REJECTED' }
  /** La DIAN no lo conoce: es seguro (re)enviarlo. */
  | { kind: 'NOT_FOUND' }
  /** El equipo no logró conectarse: problema del facturador o de su red. No llegó a la DIAN. */
  | { kind: 'UNREACHABLE' }
  /** El servicio respondió error o excedió el tiempo: pudo haberlo recibido. */
  | { kind: 'SERVICE_FAILURE' }
  /** Error de configuración o credenciales: reintentar no lo resuelve solo. */
  | { kind: 'CONFIGURATION' }

const MINUTE = 60_000

/** Anexo FE 1.9 §12.4: hay demora desde 1 minuto; se reintenta a los 2 minutos y cuatro veces más cada 2 minutos. */
export const REQUEST_TIMEOUT_MS = MINUTE
export const RETRY_MS = 2 * MINUTE
export const CONTINGENCY_ATTEMPTS = 5
/** Tras la contingencia se vigila el servicio cada 30 minutos (§12.3). */
export const MONITOR_MS = 30 * MINUTE
export const SENDING_LEASE_MS = 3 * MINUTE
const LOCAL_MAX_MS = 15 * MINUTE

export interface Transition { status: DocumentStatus, delayMs: number | null, contingency: boolean }

/**
 * Siguiente paso tras un intento. `serviceFailures` cuenta los fallos seguidos atribuibles al servicio (incluido este).
 * Solo la factura tiene contingencia tipo 04; el documento equivalente se transmite al restablecerse el servicio y las
 * notas y eventos no tienen esquema de contingencia.
 */
export function afterAttempt (outcome: Outcome, type: FiscalDocumentType, serviceFailures: number, attempts: number, alreadyContingency: boolean): Transition {
  switch (outcome.kind) {
    case 'ACCEPTED': return { status: 'ACCEPTED', delayMs: null, contingency: false }
    case 'REJECTED': return { status: 'REJECTED', delayMs: null, contingency: false }
    case 'NOT_FOUND': return { status: 'READY', delayMs: 0, contingency: false }
    case 'UNREACHABLE': return { status: 'READY', delayMs: Math.min(LOCAL_MAX_MS, 15_000 * 2 ** Math.min(attempts, 6)), contingency: false }
    case 'CONFIGURATION': return { status: 'READY', delayMs: MONITOR_MS, contingency: false }
    default:
      // SERVICE_FAILURE: la DIAN pudo haberlo recibido.
      return {
        status: 'UNCERTAIN',
        delayMs: serviceFailures >= CONTINGENCY_ATTEMPTS ? MONITOR_MS : RETRY_MS,
        contingency: type === 'INVOICE' && !alreadyContingency && serviceFailures >= CONTINGENCY_ATTEMPTS
      }
  }
}

/** Al tomar un documento: si pudo haber llegado a la DIAN se consulta antes de reenviarlo. */
export const operationFor = (status: DocumentStatus): 'SEND' | 'QUERY' => status === 'READY' ? 'SEND' : 'QUERY'

/**
 * Qué versión validó la DIAN cuando una factura pasó por contingencia. Si la tipo 04 nunca salió, lo aceptado es la 01
 * original aunque localmente ya se hubiera vuelto a firmar. Si las dos pudieron llegar y el resultado viene de una
 * consulta, no se puede afirmar cuál quedó: se declara para que una persona lo confirme.
 */
export function acceptedVersion (contingency: boolean, contingencySent: boolean, operation: 'SEND' | 'QUERY'): 'CURRENT' | 'PREVIOUS' | 'UNCONFIRMED' {
  if (!contingency) return 'CURRENT'
  if (!contingencySent) return 'PREVIOUS'

  return operation === 'SEND' ? 'CURRENT' : 'UNCONFIRMED'
}

type Deliverable = { docType: FiscalDocumentType, status: DocumentStatus, contingency: boolean, duplicate?: string | null }

/** Factura tipo 04 aún sin validar: se entrega sin la respuesta de la DIAN (anexo FE §12.2 y §12.3). Con el número en conflicto, no. */
export const pendingContingency = (document: Deliverable): boolean =>
  document.docType === 'INVOICE' && document.contingency && document.status !== 'ACCEPTED' && document.status !== 'REJECTED' && document.duplicate !== 'CONFIRMED'

/** El adquiriente puede recibirlo ahora. */
export const deliverable = (document: Deliverable): boolean => document.status === 'ACCEPTED' || pendingContingency(document)
