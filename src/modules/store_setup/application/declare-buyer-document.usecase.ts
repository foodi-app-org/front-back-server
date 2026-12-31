import {
  BUYER_DOCUMENT_MODES, BUYER_DOCUMENT_STATEMENT, type BuyerDocumentMode, type BuyerDocumentStore, notObligedWarning
} from '../domain/buyer-document'

export interface DeclareBuyerDocumentResult { success: boolean, message: string, code: string | null }

export class DeclareBuyerDocumentUseCase {
  constructor(private readonly store: BuyerDocumentStore) {}

  async execute(idStore: string, actorId: string, mode: BuyerDocumentMode, acknowledgeWarning = false): Promise<DeclareBuyerDocumentResult> {
    if (!idStore || !actorId) throw new Error('El comercio y el usuario son requeridos')
    if (!BUYER_DOCUMENT_MODES.includes(mode)) throw new Error('La declaración no es válida')
    const { signs } = await this.store.read(idStore)
    const warning = mode === 'NOT_OBLIGED' ? notObligedWarning(signs) : null

    if (warning && !acknowledgeWarning) return { success: false, message: warning, code: 'WARNING_NOT_ACKNOWLEDGED' }

    await this.store.save(idStore, actorId, { mode, statement: BUYER_DOCUMENT_STATEMENT[mode], acknowledgedSigns: warning ? signs : [] })

    return { success: true, message: 'Declaración guardada', code: null }
  }
}
