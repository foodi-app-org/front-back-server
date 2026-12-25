import type { FiscalEnvironment } from './fiscal-document'
import type { DocumentStatus } from './lifecycle'
import type { IntentStatus } from './ports'

export interface RefundNoteFacts {
  environment: FiscalEnvironment
  status: IntentStatus
  /** Facturación electrónica encendida. */
  enabled: boolean
  /** Estados de los documentos ya expedidos para esa devolución. */
  notes: readonly DocumentStatus[]
  /** Obligación de la venta original y estado de su último documento. */
  sale: { status: IntentStatus, document: DocumentStatus | null } | null
}

/**
 * El sistema no expedirá por sí mismo la nota de esa devolución: se puede registrar una de fuera sin que haya dos.
 * Es la única regla: la usan la pantalla y el registro de la nota.
 */
export function manualNoteAllowed ({ environment, status, enabled, notes, sale }: RefundNoteFacts): boolean {
  if (environment === 'TEST' || status === 'SKIPPED') return true
  if (notes.some(note => note !== 'REJECTED')) return false
  const orphan = sale !== null && (sale.status === 'BLOCKED' || sale.status === 'SKIPPED' || (sale.status === 'ISSUED' && sale.document === 'REJECTED'))

  return !enabled || status === 'BLOCKED' || orphan
}
