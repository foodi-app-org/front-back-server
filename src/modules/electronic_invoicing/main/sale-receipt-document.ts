import { receiptDocument,type ReceiptFiscalDocument } from '../application/receipt-document'
import { missingTable } from '../infrastructure/missing-table'
import { FiscalRepository } from '../infrastructure/repositories/fiscal.repository'

const STEP_MS = 150
const MAIN = new Set(['INVOICE', 'POS'])

/**
 * Documento electrónico de una venta para su comprobante. Tras cobrar, el documento se firma y valida en segundo plano:
 * se espera un momento para que la primera tirilla ya lo lleve, pero la DIAN lenta nunca impide imprimir.
 */
export async function saleReceiptDocument (storeId: string, reference: string, waitMs = 4_000, repository = new FiscalRepository(storeId)): Promise<ReceiptFiscalDocument | null> {
  const limit = Date.now() + waitMs

  try {
    for (;;) {
      const intent = await repository.intent({ sourceKind: 'SALE', reference })

      if (!intent) return null
      const document = intent.status === 'ISSUED' ? await repository.document({ intentId: intent.id }) : null
      // Solo se espera lo que está por resolverse solo: numerar, firmar o la primera respuesta de la DIAN.
      const settling = document ? document.status === 'READY' && document.attempts === 0 || document.status === 'SENDING' && document.attempts <= 1 : intent.status === 'PENDING' && intent.attempts === 0
      const left = limit - Date.now()

      if (settling && left > 0) { await new Promise(resolve => { setTimeout(resolve, Math.min(STEP_MS, left)) }); continue }
      if (!document || !MAIN.has(document.docType)) return null
      const notes = (await repository.documents({ originalId: document.id }, 20)).filter(note => note.status !== 'REJECTED' && note.duplicate !== 'CONFIRMED').map(note => note.status === 'ACCEPTED' ? note.fullNumber : `${note.fullNumber} (pendiente)`)

      return receiptDocument(document, notes)
    }
  } catch (error) {
    // Comercio sin las tablas del módulo: el comprobante sale como siempre.
    if (missingTable(error)) return null
    throw error
  }
}
