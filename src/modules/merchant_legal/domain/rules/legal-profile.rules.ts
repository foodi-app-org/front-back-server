import {
  DocumentType,
  PersonType,
  StoreLegalInput,
  StoreLegalProfileUpdateInput,
  TaxRegime
} from '../entities/store-legal-profile.entity'

/**
 * Regla del RUT (DIAN): 1 actividad principal + 1 secundaria + 2 "otras
 * actividades" => máximo 3 adicionales a la principal.
 */
export const MAX_SECONDARY_ACTIVITIES = 3

/** Versión de los términos aceptados; súbela cuando cambien los documentos. */
export const TERMS_VERSION = '2026-11-29'

const DOCUMENTS_BY_PERSON: Record<PersonType, DocumentType[]> = {
  [PersonType.NATURAL]: [DocumentType.CC, DocumentType.CE, DocumentType.PPT, DocumentType.PA, DocumentType.NIT],
  [PersonType.JURIDICA]: [DocumentType.NIT]
}

const DIGITS_ONLY = /^\d{5,15}$/
const ALPHANUMERIC = /^[A-Za-z0-9]{5,15}$/
const CIIU_CODE = /^\d{4}$/

/**
 * Dígito de verificación del NIT (algoritmo DIAN, módulo 11).
 */
export const computeNitVerificationDigit = (nit: string): string => {
  const weights = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71]
  const digits = String(nit).replaceAll(/\D/g, '').split('').reverse()
  const sum = digits.reduce((acc, d, i) => acc + Number(d) * weights[i], 0)
  const mod = sum % 11
  return String(mod > 1 ? 11 - mod : mod)
}

export const normalizeDocumentNumber = (value: string | null | undefined): string =>
  String(value ?? '').replaceAll(/[\s.\-]/g, '').toUpperCase()

const isOneOf = <T extends string>(values: Record<string, T>, value: unknown): value is T =>
  Object.values(values).includes(value as T)

/**
 * Valida (sin I/O) los datos legales enviados al registrar un comercio.
 * Devuelve la lista de errores legibles; vacía si es válido.
 */
export const validateStoreLegalInput = (input: StoreLegalInput | null | undefined): string[] => {
  if (!input) return ['Los datos legales del comercio son obligatorios']
  const errors: string[] = []

  if (!isOneOf(PersonType, input.personType)) {
    errors.push('Tipo de persona inválido')
  }
  if (!isOneOf(DocumentType, input.documentType)) {
    errors.push('Tipo de documento inválido')
  } else if (isOneOf(PersonType, input.personType) &&
    !DOCUMENTS_BY_PERSON[input.personType].includes(input.documentType)) {
    errors.push('Una persona jurídica debe registrarse con NIT')
  }

  const doc = normalizeDocumentNumber(input.documentNumber)
  const docPattern = input.documentType === DocumentType.PA ? ALPHANUMERIC : DIGITS_ONLY
  if (!docPattern.test(doc)) {
    errors.push('Número de documento inválido (5 a 15 caracteres)')
  }

  const businessName = String(input.businessName ?? '').trim()
  if (businessName.length < 3 || businessName.length > 150) {
    errors.push('La razón social / nombre debe tener entre 3 y 150 caracteres')
  }

  if (input.personType === PersonType.JURIDICA) {
    if (String(input.legalRepresentative ?? '').trim().length < 3) {
      errors.push('El representante legal es obligatorio para persona jurídica')
    }
    if (!DIGITS_ONLY.test(normalizeDocumentNumber(input.legalRepresentativeDocument))) {
      errors.push('El documento del representante legal es inválido')
    }
  }

  if (!isOneOf(TaxRegime, input.taxRegime)) {
    errors.push('Régimen tributario inválido')
  } else if (input.personType === PersonType.JURIDICA && input.taxRegime === TaxRegime.NO_RESPONSABLE_IVA) {
    // ONB-14: la no responsabilidad de IVA es solo para personas naturales (art. 437 par. 3 ET).
    errors.push('Una persona jurídica no puede ser no responsable de IVA')
  }

  const primary = String(input.primaryActivity ?? '').trim()
  const secondary = (input.secondaryActivities ?? []).map(c => String(c).trim()).filter(Boolean)
  if (!CIIU_CODE.test(primary)) {
    errors.push('Debes seleccionar la actividad económica principal')
  }
  if (secondary.length > MAX_SECONDARY_ACTIVITIES) {
    errors.push(`Máximo ${MAX_SECONDARY_ACTIVITIES} actividades secundarias`)
  }
  if (secondary.some(c => !CIIU_CODE.test(c))) {
    errors.push('Código de actividad secundaria inválido')
  }
  if (new Set(secondary).size !== secondary.length || secondary.includes(primary)) {
    errors.push('Las actividades económicas no pueden repetirse')
  }

  if (input.acceptTerms !== true) errors.push('Debes aceptar los términos y condiciones')
  if (input.acceptPrivacy !== true) errors.push('Debes autorizar el tratamiento de datos personales')
  if (input.acceptFundsOrigin !== true) errors.push('Debes declarar el origen lícito de los fondos')

  return errors
}

/** Códigos CIIU únicos (principal primero) declarados en el input. */
export const activityCodesOf = (input: StoreLegalInput): string[] => [
  String(input.primaryActivity).trim(),
  ...(input.secondaryActivities ?? []).map(c => String(c).trim()).filter(Boolean)
]

/** Tolerancia de reloj para `effectiveFrom` "ahora" enviado por el cliente. */
export const EFFECTIVE_FROM_CLOCK_SKEW_MS = 5 * 60 * 1000

/**
 * R4.02/R4.04: valida el cambio del perfil fiscal. `effectiveFrom` futuro = cambio programado;
 * pasado se rechaza (las ventas emitidas conservan su snapshot y no se reprocesan).
 * @returns errores y la vigencia normalizada (ahora si no se envía).
 */
export const validateLegalProfileUpdate = (
  input: Partial<StoreLegalProfileUpdateInput> | null | undefined,
  now: Date
): { errors: string[], effectiveFrom: Date } => {
  const errors: string[] = []
  if (!input) return { errors: ['Datos del perfil requeridos'], effectiveFrom: now }
  if (!(Object.values(TaxRegime) as string[]).includes(String(input.taxRegime))) errors.push('Régimen tributario no válido')
  if (typeof input.isFranchise !== 'boolean') errors.push('Indica si el comercio opera como franquicia')
  const reason = String(input.reason ?? '').trim()
  if (!reason) errors.push('El motivo del cambio es obligatorio')
  if (reason.length > 255) errors.push('El motivo no puede superar 255 caracteres')
  if (String(input.tradeName ?? '').trim().length > 150) errors.push('El nombre comercial no puede superar 150 caracteres')
  let effectiveFrom = now
  if (input.effectiveFrom) {
    const parsed = new Date(input.effectiveFrom)
    if (Number.isNaN(parsed.getTime())) errors.push('Fecha de vigencia no válida')
    else if (parsed.getTime() < now.getTime() - EFFECTIVE_FROM_CLOCK_SKEW_MS) errors.push('La vigencia no puede ser retroactiva')
    else effectiveFrom = parsed.getTime() < now.getTime() ? now : parsed
  }
  return { errors, effectiveFrom }
}
