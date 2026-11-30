export const PersonType = {
  NATURAL: 'NATURAL',
  JURIDICA: 'JURIDICA'
} as const
export type PersonType = (typeof PersonType)[keyof typeof PersonType]

export const DocumentType = {
  CC: 'CC',
  CE: 'CE',
  PPT: 'PPT',
  PA: 'PA',
  NIT: 'NIT'
} as const
export type DocumentType = (typeof DocumentType)[keyof typeof DocumentType]

export const TaxRegime = {
  RESPONSABLE_IVA: 'RESPONSABLE_IVA',
  NO_RESPONSABLE_IVA: 'NO_RESPONSABLE_IVA',
  REGIMEN_SIMPLE: 'REGIMEN_SIMPLE'
} as const
export type TaxRegime = (typeof TaxRegime)[keyof typeof TaxRegime]

/**
 * Datos legales que envía el cliente al registrar el comercio.
 */
export interface StoreLegalInput {
  personType: PersonType
  documentType: DocumentType
  documentNumber: string
  businessName: string
  legalRepresentative?: string | null
  legalRepresentativeDocument?: string | null
  taxRegime: TaxRegime
  /** Código CIIU de la actividad principal. */
  primaryActivity: string
  /** Códigos CIIU de actividades secundarias (máx. 3). */
  secondaryActivities?: string[] | null
  acceptTerms: boolean
  acceptPrivacy: boolean
  acceptFundsOrigin: boolean
}

/**
 * Perfil legal persistido del comercio (1:1 con stores).
 */
export interface StoreLegalProfile {
  slpId: string
  idStore: string
  personType: PersonType
  documentType: DocumentType
  documentNumber: string
  verificationDigit: string | null
  businessName: string
  legalRepresentative: string | null
  legalRepresentativeDocument: string | null
  taxRegime: TaxRegime
  termsVersion: string
  acceptedTermsAt: Date
  acceptedPrivacyAt: Date
  acceptedFundsOriginAt: Date
  createdAt?: Date
  updatedAt?: Date
}

export interface StoreEconomicActivity {
  seaId: string
  idStore: string
  eaId: string
  isPrimary: boolean
  createdAt?: Date
}
