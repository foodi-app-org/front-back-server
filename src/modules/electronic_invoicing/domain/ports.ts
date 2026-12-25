import type { RefundFacts, SaleFacts } from './build-document'
import type { EligibilityReason, FiscalSettings } from './eligibility'
import type {
 FiscalDocument, FiscalDocumentType, FiscalEnvironment, FiscalIssuance, FiscalParty
} from './fiscal-document'
import type { DocumentStatus, Outcome } from './lifecycle'

export type IntentStatus = 'PENDING' | 'ISSUED' | 'SKIPPED' | 'BLOCKED'
export interface FiscalIntent {
  /** Ambiente vigente al nacer la obligación: lo vendido en pruebas no se expide en producción. */
  environment: FiscalEnvironment
  id: string, sourceKind: 'SALE' | 'REFUND', sourceId: string, reference: string, status: IntentStatus, reasons: EligibilityReason[]
  attempts: number, nextAttemptAtMs: number, createdAtMs: number
}

export interface StoredDocument {
  id: string, intentId: string, sourceKind: string, sourceId: string, saleId: string | null, reference: string, docType: FiscalDocumentType
  environment: FiscalEnvironment, rangeId: string, fullNumber: string, code: string, status: DocumentStatus, contingency: boolean
  snapshot: FiscalDocument, snapshotHash: string, issuance: FiscalIssuance, fileName: string, xml: string, xmlHash: string
  applicationResponse: string | null, statusCode: string | null, messages: string[], trackId: string | null
  previousXml: string | null
  /** La versión tipo 04 pudo llegar a la DIAN: se marca al tomarla para enviar, antes de salir a la red. */
  contingencySent: boolean
  /** Validado sin poder afirmar si la DIAN tiene la versión 01 o la 04: una persona debe confirmarlo. */
  versionUnconfirmed: boolean
  /** SEEN: la DIAN dijo que el número ya existe. CONFIRMED: además no conoce este código. */
  duplicate: 'SEEN' | 'CONFIRMED' | null
  attempts: number, serviceFailures: number, nextAttemptAtMs: number | null, originalId: string | null, issuedAtMs: number, acceptedAtMs: number | null
}

export interface FiscalRange {
  id: string, docType: FiscalDocumentType, environment: FiscalEnvironment, resolution: string, prefix: string
  fromNumber: bigint, toNumber: bigint, nextNumber: bigint, validFrom: string, validTo: string, active: boolean
}

export interface RefundSource extends RefundFacts { saleId: string, completed: boolean, taxed: boolean }

/** Lecturas de lo que otros módulos ya persistieron. Nunca escribe en ellos. */
export interface FiscalSourceReader {
  sale: (saleId: string) => Promise<SaleFacts | null>
  refund: (refundId: string) => Promise<RefundSource | null>
  vatResponsible: (at: Date) => Promise<boolean>
  customer: (clientId: string | null) => Promise<FiscalParty | null>
}

export class NumberingError extends Error { constructor (readonly code: string, message: string) { super(message); this.name = 'NumberingError' } }
export type { FiscalSettings }

/** Certificado, PIN o clave maestra ausentes o inválidos: requiere a una persona, no un reintento. */
export class CredentialError extends Error {}

/** Marca de agua de consecutivos guardada fuera de la base. */
/** Marca externa por numeración (`fenceKey`). `last` es null si no existe o no se puede leer su contenido. */
export interface NumberingFence { last: (key: string) => bigint | null, advance: (key: string, number: bigint) => void }

export interface ServiceReply { outcome: Outcome, statusCode: string | null, messages: string[], applicationResponse: string | null, trackId: string | null }
export interface FiscalGateway {
  send: (fileName: string, xml: string) => Promise<ServiceReply>
  status: (code: string) => Promise<ServiceReply>
  sendTestSet: (fileName: string, xml: string, testSetId: string) => Promise<ServiceReply>
  statusZip: (trackId: string) => Promise<ServiceReply>
}

/** Credenciales abiertas de un comercio: generan el código único y el XML firmado sin exponer la clave. */
export interface DocumentSealer {
  /** Lanza CredentialError si el certificado no está vigente. */
  assertUsable: (at: Date) => void
  technicalKey: (rangeId: string) => Promise<string | null>
  seal: (document: FiscalDocument, issuance: FiscalIssuance, technicalKey: string | null) => { code: string, xml: string }
  /** Vuelve a firmar con otra expedición conservando el código único. */
  reseal: (document: FiscalDocument, issuance: FiscalIssuance, code: string) => string
  gateway: () => FiscalGateway
}

export interface TransmissionAttempt { operation: string, outcome: string, statusCode: string | null, messages: string[], xmlHash: string, startedAtMs: number, endedAtMs: number }
export interface IntentChange { status: IntentStatus, reasons?: EligibilityReason[], docType?: string | null, nextAttemptAtMs?: number, attempts?: number }

/** Persistencia fiscal. `Tx` es opaca para la aplicación. */
export interface FiscalStore<Tx = unknown> {
  readonly storeId: string
  transaction: <T>(work: (transaction: Tx) => Promise<T>) => Promise<T>
  settings: () => Promise<FiscalSettings>
  saveSettings: (settings: FiscalSettings, actorId: string, now: number) => Promise<void>
  secretHints: () => Promise<Array<{ name: string, hint: string | null }>>
  ranges: () => Promise<FiscalRange[]>
  createRange: (range: FiscalRange, actorId: string, now: number) => Promise<void>
  usableRange: (docType: FiscalDocumentType, environment: FiscalEnvironment, today: string) => Promise<FiscalRange | null>
  advanceRange: (id: string, next: bigint, now: number) => Promise<boolean>
  /** Reevalúa lo bloqueado cuando cambia la configuración que pudo causarlo. */
  reopenBlocked: (now: number) => Promise<number>
  /** Adelanta las devoluciones en espera de una venta. */
  wakeRefunds: (reference: string, now: number) => Promise<void>
  /** Cierra un documento cuyo número pertenece a otro ante la DIAN (conflicto comprobado). */
  abandon: (id: string, now: number) => Promise<boolean>
  clientExists: (clientId: string) => Promise<boolean>
  saveCustomer: (clientId: string, party: FiscalParty, actorId: string, now: number) => Promise<void>
  takeNumber: (range: FiscalRange, now: number, transaction: Tx) => Promise<bigint>
  nextCounter: (name: string, transaction: Tx) => Promise<number>
  intent: (where: { sourceKind: string, sourceId: string }) => Promise<FiscalIntent | null>
  moveIntent: (id: string, from: IntentStatus, change: IntentChange, now: number, transaction?: Tx) => Promise<boolean>
  /** Última revisión que cumple el filtro. */
  document: (where: { id: string } | { intentId: string }) => Promise<StoredDocument | null>
  adjustments: (originalId: string, transaction: Tx) => Promise<StoredDocument[]>
  revisions: (intentId: string, transaction: Tx) => Promise<number>
  insertDocument: (row: Record<string, unknown>, transaction: Tx) => Promise<void>
  claim: (id: string, now: number, leaseUntilMs: number) => Promise<{ document: StoredDocument, from: DocumentStatus } | null>
  finish: (id: string, leaseUntilMs: number, change: Record<string, unknown>, attempt: TransmissionAttempt) => Promise<boolean>
}
