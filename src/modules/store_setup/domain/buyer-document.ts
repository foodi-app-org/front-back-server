import { PersonType } from '@modules/merchant_legal/domain/entities/store-legal-profile.entity'
import { isVatResponsible, type TaxProfile } from '@modules/taxes/domain/tax-profile'

/**
 * D4 (H-02): qué documento recibe el comprador mientras la facturación electrónica no está activa. Es una declaración
 * del propietario: queda quién y cuándo, y no afirma que el comercio cumpla.
 */
export const BUYER_DOCUMENT_MODES = ['NOT_OBLIGED', 'EXTERNAL_SYSTEM'] as const
export type BuyerDocumentMode = (typeof BUYER_DOCUMENT_MODES)[number]

export const BUYER_DOCUMENT_COMPONENT = 'BuyerDocument'
export const BUYER_DOCUMENT_KEY = 'declaration'

/** Lo que el propietario declara, guardado con la respuesta para que el historial no dependa del texto de hoy. */
export const BUYER_DOCUMENT_STATEMENT: Readonly<Record<BuyerDocumentMode, string>> = {
  NOT_OBLIGED: 'No estoy obligado a facturar (lo confirmé con mi contador)',
  EXTERNAL_SYSTEM: 'Facturo con otro sistema'
}

export const OBLIGATION_SIGNS = ['VAT_RESPONSIBLE', 'INC_RESPONSIBLE', 'LEGAL_ENTITY'] as const
export type ObligationSign = (typeof OBLIGATION_SIGNS)[number]

const SIGN_LABEL: Readonly<Record<ObligationSign, string>> = {
  VAT_RESPONSIBLE: 'responsable de IVA', INC_RESPONSIBLE: 'responsable de INC', LEGAL_ENTITY: 'persona jurídica'
}

export interface BuyerDocumentDeclaration {
  mode: BuyerDocumentMode
  statement: string
  /** Señales de obligación que el propietario vio y aceptó al declarar «no obligado». */
  acknowledgedSigns: ObligationSign[]
}

/** Datos del perfil legal que contradicen, en principio, un «no obligado». */
export const obligationSigns = (
  profile: Pick<TaxProfile, 'regime' | 'vatResponsible' | 'incResponsibleDeclared'>, personType: string | null
): ObligationSign[] => [
  ...(profile.regime !== null && isVatResponsible(profile) ? ['VAT_RESPONSIBLE' as const] : []),
  ...(profile.regime !== null && profile.incResponsibleDeclared === true ? ['INC_RESPONSIBLE' as const] : []),
  ...(personType === PersonType.JURIDICA ? ['LEGAL_ENTITY' as const] : [])
]

export const notObligedWarning = (signs: readonly ObligationSign[]): string | null => signs.length === 0
  ? null
  : `El perfil legal del comercio dice que es ${signs.map(sign => SIGN_LABEL[sign]).join(' y ')}. En ese caso lo habitual es estar obligado a facturar. Confírmalo con tu contador antes de declarar lo contrario.`

const isOneOf = <T extends string>(options: readonly T[], value: unknown): value is T => (options as readonly unknown[]).includes(value)

export const parseBuyerDocument = (value: unknown): BuyerDocumentDeclaration | null => {
  if (typeof value !== 'object' || value === null) return null
  const { mode, statement, acknowledgedSigns } = value as Record<string, unknown>

  if (!isOneOf(BUYER_DOCUMENT_MODES, mode) || typeof statement !== 'string' || !Array.isArray(acknowledgedSigns)) return null
  if (!acknowledgedSigns.every(sign => isOneOf(OBLIGATION_SIGNS, sign))) return null

  return { mode, statement, acknowledgedSigns }
}

/** El perfil legal cambió después de declarar, o la advertencia nunca se aceptó: hay que confirmarla de nuevo. */
export const needsReview = (declaration: BuyerDocumentDeclaration | null, signs: readonly ObligationSign[]): boolean =>
  declaration?.mode === 'NOT_OBLIGED' && signs.some(sign => !declaration.acknowledgedSigns.includes(sign))

export interface BuyerDocumentRecord {
  declaration: BuyerDocumentDeclaration | null
  declaredAt: Date | null
  /** Id del usuario que declaró. */
  declaredBy: string | null
  signs: ObligationSign[]
  /** Con facturación electrónica activa la app expide el documento: la declaración no hace falta. */
  electronicInvoicing: boolean
}

export interface BuyerDocumentStore {
  read(idStore: string): Promise<BuyerDocumentRecord>
  save(idStore: string, actorId: string, declaration: BuyerDocumentDeclaration): Promise<void>
}

export const isBuyerDocumentSettled = (record: BuyerDocumentRecord): boolean =>
  record.electronicInvoicing || (record.declaration !== null && !needsReview(record.declaration, record.signs))
