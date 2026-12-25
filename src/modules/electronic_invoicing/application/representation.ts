import {
 big, type FiscalDocumentType, money, TAX_SCHEME_NAME
} from '../domain/fiscal-document'
import type { StoredDocument } from '../domain/ports'
import { verificationUrl } from '../domain/unique-codes'

const TITLE: Readonly<Record<FiscalDocumentType, string>> = {
  INVOICE: 'Factura electrónica de venta', POS: 'Documento equivalente electrónico del tiquete de máquina registradora con sistema P.O.S.', CREDIT_NOTE: 'Nota crédito electrónica',
  POS_ADJUSTMENT: 'Nota de ajuste del documento equivalente electrónico', SUPPORT: 'Documento soporte en adquisiciones a no obligados a facturar', SUPPORT_ADJUSTMENT: 'Nota de ajuste del documento soporte'
}
/** Tabla 13.3.4.2, solo los medios que informa el sistema. */
const MEANS_NAME: Readonly<Record<string, string>> = { 10: 'Efectivo', 47: 'Transferencia', ZZZ: 'Otro' }

/**
 * Representación gráfica: solo reordena el documento persistido. No consulta catálogo, configuración ni la venta, así
 * una reimpresión años después dice lo mismo que lo expedido.
 */
export function fiscalRepresentation (stored: StoredDocument) {
  const { snapshot: doc, issuance } = stored

  return {
    title: TITLE[doc.type], number: stored.fullNumber, code: stored.code, codeName: doc.type === 'INVOICE' ? 'CUFE' : doc.type.startsWith('SUPPORT') ? 'CUDS' : 'CUDE',
    issueDate: issuance.issueDate, issueTime: issuance.issueTime, verificationUrl: verificationUrl(stored.code, stored.environment), reference: stored.reference,
    /** Lo que se puede afirmar al cliente: nunca «validado» sin la respuesta de la DIAN. */
    notice: stored.environment === 'TEST' ? 'Documento de prueba sin validez fiscal'
      : stored.status === 'ACCEPTED' ? 'Documento validado por la DIAN' : stored.status === 'REJECTED' ? 'Documento rechazado por la DIAN: sin validez fiscal'
        : stored.contingency ? 'Expedido en contingencia: pendiente de validación por la DIAN' : 'Pendiente de validación por la DIAN',
    authorization: issuance.authorization && { ...issuance.authorization, prefix: issuance.prefix },
    issuer: { name: doc.issuer.legalName, tradeName: doc.issuer.tradeName ?? null, id: `${doc.issuer.documentNumber}-${doc.issuer.verificationDigit ?? ''}`, address: doc.issuer.address ? `${doc.issuer.address.line}, ${doc.issuer.address.municipality}` : null, responsibilities: doc.issuer.responsibilities },
    customer: { name: doc.counterparty.legalName, id: doc.counterparty.documentNumber, email: doc.counterparty.email ?? null },
    payment: { form: doc.payment.form === '1' ? 'Contado' : 'Crédito', means: MEANS_NAME[doc.payment.means] ?? 'Otro', dueDate: doc.payment.dueDate },
    /** Ausente en documentos expedidos antes de guardar este dato. */
    software: issuance.software ?? null,
    pos: doc.pos ? { register: doc.pos.register, cashier: doc.pos.cashier } : null,
    lines: doc.lines.map(line => ({
      code: line.code, description: line.description, quantity: line.quantity, gross: money(line.gross), discount: money(line.discount), net: money(line.net), free: line.free,
      tax: line.tax ? money(line.tax.amount) : null, taxName: line.tax ? TAX_SCHEME_NAME[line.tax.scheme] : null, taxRate: line.tax?.kind === 'PERCENT' ? line.tax.rate : null
    })),
    taxes: doc.taxes.map(tax => ({ name: TAX_SCHEME_NAME[tax.scheme], rate: tax.kind === 'PERCENT' ? tax.rate : null, base: money(tax.base), amount: money(tax.amount) })),
    charges: doc.charges.map(charge => ({ reason: charge.reason, amount: money(charge.amount) })),
    subtotal: money(doc.totals.lines), taxTotal: money(doc.totals.taxes), discountTotal: money(String(doc.lines.reduce((total, line) => total + big(line.discount), 0n))), total: money(doc.totals.payable),
    corrects: doc.reference ? { number: doc.reference.number, code: doc.reference.code, reason: doc.correction?.description ?? null } : null
  }
}
