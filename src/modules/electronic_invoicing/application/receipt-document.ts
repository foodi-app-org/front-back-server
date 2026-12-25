import { deliverable } from '../domain/lifecycle'
import type { StoredDocument } from '../domain/ports'
import { fiscalRepresentation } from './representation'

/** Lo que el comprobante de la caja (tirilla, WhatsApp) dice del documento electrónico de la venta. */
export interface ReceiptFiscalDocument {
  title: string, number: string, codeName: string, code: string, verificationUrl: string, notice: string
  /** Falso en pruebas o sin validar (salvo contingencia): el comprobante conserva la leyenda de documento no fiscal. */
  official: boolean
  /** Datos obligatorios de la representación gráfica que el comprobante no trae por sí mismo. */
  details: Array<{ label: string, value: string }>
  /** Notas que ya ajustan el documento. */
  adjustments: string[]
}

/** Un documento rechazado, o cuyo número la DIAN tiene con otro código, no respalda la venta: devuelve null y el comprobante sigue siendo no fiscal. */
export function receiptDocument (stored: StoredDocument, adjustments: readonly string[] = []): ReceiptFiscalDocument | null {
  if (stored.status === 'REJECTED' || stored.duplicate === 'CONFIRMED') return null
  const view = fiscalRepresentation(stored)
  const { authorization, software } = view
  const rows: Array<[string, string | null]> = [
    ['Generación', `${view.issueDate} ${view.issueTime.slice(0, 8)}`],
    ['Emisor', view.issuer.name], ['NIT', view.issuer.id], ['Responsabilidades', view.issuer.responsibilities.join(', ')],
    ['Adquirente', view.customer.name], ['Identificación', view.customer.id], ['Forma de pago', `${view.payment.form}, ${view.payment.means}`],
    ['Caja', view.pos?.register ?? null], ['Atendió', view.pos?.cashier ?? null],
    ['Autorización', authorization && `${authorization.resolution}, ${authorization.prefix} ${authorization.from} a ${authorization.to}, vigente ${authorization.validFrom} a ${authorization.validTo}`],
    ['Software', software && `${software.name}, ${software.manufacturer}, NIT ${software.manufacturerId}`]
  ]

  return {
    title: view.title, number: view.number, codeName: view.codeName, code: view.code, verificationUrl: view.verificationUrl, notice: view.notice, official: stored.environment === 'PRODUCTION' && deliverable(stored),
    details: rows.filter((row): row is [string, string] => Boolean(row[1])).map(([label, value]) => ({ label, value })), adjustments: [...adjustments]
  }
}
