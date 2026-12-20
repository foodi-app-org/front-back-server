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
  /** C1: responsable de IVA declarado en el alta (solo tiene sentido en REGIMEN_SIMPLE); omitido = se deriva del régimen. */
  vatResponsible?: boolean | null
  /** D-11: responsable de INC declarado en el alta; omitido = sin declarar. */
  incResponsible?: boolean | null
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
  /** R4.06 (ONB-8): restaurante de franquicia → IVA 19 en lugar de INC (art. 426 par. E.T.). */
  isFranchise?: boolean
  /** D-11 (RT-03-01): responsable de INC. null = sin declarar (legacy): se deriva en loadTaxProfile. */
  incResponsible?: boolean | null
  /** C1: responsable de IVA. null = sin declarar: se deriva del régimen (solo NO_RESPONSABLE_IVA → no). */
  vatResponsible?: boolean | null
  /** C3: productor de bienes exentos (art. 477 ET). null = sin declarar: se conserva el comportamiento previo. */
  exemptProducer?: boolean | null
  /** R4.13 (ONB-4): nombre comercial, distinto de la razón social (`businessName`). */
  tradeName?: string | null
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

/** Datos fiscales versionados del perfil legal (R4.02/R4.04). */
export interface StoreFiscalSnapshot {
  taxRegime: TaxRegime
  isFranchise: boolean
  tradeName: string | null
  /** D-11: responsable de INC; ausente/null en versiones anteriores = sin declarar. */
  incResponsible?: boolean | null
  /** C1: responsable de IVA; ausente/null en versiones anteriores = sin declarar. */
  vatResponsible?: boolean | null
  /** C3: productor de bienes exentos; ausente/null en versiones anteriores = sin declarar. */
  exemptProducer?: boolean | null
}

/** Cambio del perfil fiscal pedido por el propietario. `effectiveFrom` ausente = inmediato. */
export interface StoreLegalProfileUpdateInput {
  taxRegime: TaxRegime
  isFranchise: boolean
  tradeName?: string | null
  /** D-11: responsable de INC; omitido = sin declarar (null), igual que tradeName. */
  incResponsible?: boolean | null
  /** C1: responsable de IVA; omitido = sin declarar (null). Con REGIMEN_SIMPLE distingue al no responsable (art. 437 par. 4 ET). */
  vatResponsible?: boolean | null
  /** C3: productor de bienes exentos; omitido = sin declarar (null). false = minorista: lo exento se vende como excluido. */
  exemptProducer?: boolean | null
  /** ISO 8601; futuro = cambio programado. No se acepta retroactivo. */
  effectiveFrom?: string | null
  reason: string
  /**
   * Versión vigente que vio el formulario (`currentVersionId` de la vista). Si al guardar rige otra, el cambio se
   * rechaza: otra sesión lo modificó y este guardado lo revertiría. null = el formulario no vio ninguna versión;
   * omitido = sin verificación (clientes anteriores).
   */
  expectedVersionId?: string | null
}

/** Versión del perfil fiscal: append-only; rige desde `effectiveFrom` hasta la siguiente. */
export interface StoreTaxProfileVersion {
  stpvId: string
  idStore: string
  effectiveFrom: Date
  actorId: string
  reason: string
  snapshot: StoreFiscalSnapshot
  previousSnapshot: StoreFiscalSnapshot | null
  /** H5: programada reemplazada por un cambio inmediato posterior o cancelada; no rige nunca. */
  supersededAt?: Date | null
  supersededBy?: string | null
  createdAt?: Date
}

/** Resultado de un cambio fiscal: la versión creada y cuántas programadas quedaron reemplazadas (H5). */
export interface StoreFiscalChangeResult {
  version: StoreTaxProfileVersion
  supersededCount: number
}

/** Estado de una versión del perfil fiscal en un instante dado. */
export const FiscalVersionStatus = {
  /** Rige ahora. */
  CURRENT: 'CURRENT',
  /** Programada: aún no rige (`effectiveFrom` futuro). */
  SCHEDULED: 'SCHEDULED',
  /** Rigió y fue sustituida por una versión posterior. */
  PAST: 'PAST',
  /** Programada que nunca rigió: cancelada o reemplazada por un cambio inmediato (H5). */
  REPLACED: 'REPLACED'
} as const
export type FiscalVersionStatus = typeof FiscalVersionStatus[keyof typeof FiscalVersionStatus]

export interface StoreTaxProfileVersionView extends StoreTaxProfileVersion {
  status: FiscalVersionStatus
}

/** Vista del perfil fiscal para el propietario: identidad, estado vigente y versiones recientes. */
export interface StoreLegalProfileView {
  personType: PersonType
  documentType: DocumentType
  businessName: string
  /** Estado fiscal vigente: la versión que rige ahora o, sin versiones, el perfil guardado. */
  current: StoreFiscalSnapshot
  /** Más recientes primero. */
  versions: StoreTaxProfileVersionView[]
  /** Versión que rige ahora; null si aún no hay versiones (rige el perfil guardado). */
  currentVersionId: string | null
}
