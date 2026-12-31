/**
 * Maestro de terceros (roadmap 07 §42.1, D-P1): proveedores hoy, clientes con documento y transportadores
 * mañana. Un tercero se identifica por su documento dentro del comercio; nunca se borra si tiene documentos
 * (se archiva). Sus responsabilidades tributarias se versionan por fecha: una factura se evalúa con el perfil
 * vigente en su fecha, no con el actual.
 */
export const DOCUMENT_TYPES = ['NIT', 'CC', 'CE', 'TI', 'PAS', 'PEP', 'PPT', 'DIE', 'NIT_EXT'] as const
export type DocumentType = typeof DOCUMENT_TYPES[number]

/** Códigos de tipo de documento de la DIAN (tabla 13.2.1 del anexo de facturación electrónica). */
export const DIAN_DOCUMENT_CODE: Readonly<Record<DocumentType, string>> = {
  NIT: '31', CC: '13', CE: '22', TI: '12', PAS: '41', PEP: '47', PPT: '48', DIE: '42', NIT_EXT: '50'
}

export const PERSON_KINDS = ['NATURAL', 'JURIDICA'] as const
export type PersonKind = typeof PERSON_KINDS[number]

export const THIRD_PARTY_STATUSES = ['ACTIVE', 'ARCHIVED'] as const
export type ThirdPartyStatus = typeof THIRD_PARTY_STATUSES[number]

const NUMERIC_DOCUMENTS: ReadonlySet<DocumentType> = new Set(['NIT', 'CC', 'TI'])

export class ThirdPartyError extends Error {
  constructor (readonly code: string, message: string) {
    super(message)
    this.name = 'ThirdPartyError'
  }
}

const fail = (code: string, message: string): never => { throw new ThirdPartyError(code, message) }

/** Dígito de verificación del NIT (DIAN, módulo 11 con pesos primos de derecha a izquierda). */
export function nitCheckDigit (nit: string): string {
  if (!/^\d{1,15}$/.test(nit)) fail('THIRD_PARTY_DOCUMENT_INVALID', 'El NIT solo admite números')
  const weights = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71]
  let sum = 0

  for (let i = 0; i < nit.length; i++) sum += Number(nit[nit.length - 1 - i]) * weights[i]
  const residue = sum % 11

  return String(residue > 1 ? 11 - residue : residue)
}

/**
 * NIT con su dígito de verificación pegado: uno de empresa tiene 9 dígitos (empieza por 8 o 9) y uno de persona, hasta 10. El
 * que sobra se separa solo si de verdad es su dígito; si no, es un número mal escrito. null: no trae dígito pegado.
 */
export function splitJoinedNit (docNumber: string): { base: string, dv: string } | null {
  if (!/^(?:[89]\d{9}|\d{11})$/.test(docNumber)) return null
  const base = docNumber.slice(0, -1)
  const dv = docNumber.slice(-1)

  return nitCheckDigit(base) === dv ? { base, dv } : null
}

export interface ThirdPartyInput {
  kind: PersonKind
  docType: DocumentType
  docNumber: string
  dv?: string | null
  name: string
  tradeName?: string | null
  email?: string | null
  phone?: string | null
  address?: string | null
  municipalityCode?: string | null
  contactName?: string | null
  paymentTermDays?: number | null
  isSupplier: boolean
  isCustomer: boolean
  notes?: string | null
}

export interface ThirdPartyData extends Omit<ThirdPartyInput, 'dv'> {
  dv: string | null
  tradeName: string | null
  email: string | null
  phone: string | null
  address: string | null
  municipalityCode: string | null
  contactName: string | null
  paymentTermDays: number
  notes: string | null
}

const optional = (value: string | null | undefined, max: number, field: string): string | null => {
  const text = (value ?? '').trim()

  if (!text) return null
  if (text.length > max) fail('THIRD_PARTY_FIELD_TOO_LONG', `${field}: máximo ${max} caracteres`)

  return text
}

/** Normaliza y valida un tercero. Lanza ThirdPartyError con el primer problema encontrado. */
export function validateThirdParty (input: ThirdPartyInput, splitDigit = true): ThirdPartyData {
  if (!PERSON_KINDS.includes(input.kind)) fail('THIRD_PARTY_KIND_INVALID', 'Indica si es persona natural o jurídica')
  if (!DOCUMENT_TYPES.includes(input.docType)) fail('THIRD_PARTY_DOCUMENT_TYPE_INVALID', 'Tipo de documento no admitido')
  const written = String(input.docNumber ?? '').replace(/[\s.]/g, '').toUpperCase()
  // La misma regla que la importación: guardado con el dígito pegado, el proveedor del Excel no lo encontraría y se duplicaría.
  const joined = splitDigit && input.docType === 'NIT' ? splitJoinedNit(written) : null
  const docNumber = joined?.base ?? written

  if (NUMERIC_DOCUMENTS.has(input.docType)) {
    if (!/^\d{3,15}$/.test(docNumber)) fail('THIRD_PARTY_DOCUMENT_INVALID', 'El número de documento solo admite de 3 a 15 dígitos')
  } else if (!/^[A-Z0-9-]{3,20}$/.test(docNumber)) {
    fail('THIRD_PARTY_DOCUMENT_INVALID', 'El número de documento admite de 3 a 20 letras, números o guiones')
  }
  if (input.kind === 'JURIDICA' && input.docType !== 'NIT' && input.docType !== 'NIT_EXT') {
    fail('THIRD_PARTY_KIND_INVALID', 'Una persona jurídica se identifica con NIT')
  }
  let dv: string | null = null

  if (input.docType === 'NIT') {
    dv = nitCheckDigit(docNumber)
    const given = (input.dv ?? '').trim()

    if (given && given !== dv && !(joined && given === nitCheckDigit(written))) fail('THIRD_PARTY_DV_INVALID', `El dígito de verificación no corresponde al NIT (es ${dv})`)
  }
  const name = (input.name ?? '').trim()

  if (name.length < 2 || name.length > 200) fail('THIRD_PARTY_NAME_INVALID', 'El nombre o razón social debe tener entre 2 y 200 caracteres')
  const email = optional(input.email, 160, 'Correo')

  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('THIRD_PARTY_EMAIL_INVALID', 'El correo no es válido')
  const phone = optional(input.phone, 30, 'Teléfono')

  if (phone && !/^\+?[\d\s()-]{5,30}$/.test(phone)) fail('THIRD_PARTY_PHONE_INVALID', 'El teléfono no es válido')
  const municipalityCode = optional(input.municipalityCode, 5, 'Municipio')

  if (municipalityCode && !/^\d{5}$/.test(municipalityCode)) fail('THIRD_PARTY_MUNICIPALITY_INVALID', 'El código de municipio (DIVIPOLA) tiene 5 dígitos')
  const paymentTermDays = input.paymentTermDays ?? 0

  if (!Number.isInteger(paymentTermDays) || paymentTermDays < 0 || paymentTermDays > 365) {
    fail('THIRD_PARTY_TERM_INVALID', 'El plazo de pago va de 0 a 365 días')
  }
  if (!input.isSupplier && !input.isCustomer) fail('THIRD_PARTY_ROLE_REQUIRED', 'Marca al menos un rol: proveedor o cliente')

  return {
    kind: input.kind,
    docType: input.docType,
    docNumber,
    dv,
    name,
    tradeName: optional(input.tradeName, 200, 'Nombre comercial'),
    email,
    phone,
    address: optional(input.address, 200, 'Dirección'),
    municipalityCode,
    contactName: optional(input.contactName, 120, 'Contacto'),
    paymentTermDays,
    isSupplier: Boolean(input.isSupplier),
    isCustomer: Boolean(input.isCustomer),
    notes: optional(input.notes, 500, 'Notas')
  }
}

/** Responsabilidades tributarias del tercero (RUT) con vigencia. [VALIDAR CONTADOR] los efectos de cada una. */
export interface TaxProfileFlags {
  vatResponsible: boolean
  incResponsible: boolean
  largeTaxpayer: boolean
  selfWithholder: boolean
  simpleRegime: boolean
  invoicingObligation: boolean
}

export interface TaxProfileInput extends TaxProfileFlags {
  validFrom: string
  reason: string
}

export interface TaxProfileVersion extends TaxProfileFlags {
  id: string
  thirdPartyId: string
  validFrom: string
  validTo: string | null
  actorId: string
  reason: string
  createdAt: string
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export function isIsoDate (value: string): boolean {
  if (!ISO_DATE.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)

  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function validateTaxProfile (input: TaxProfileInput): TaxProfileInput {
  if (!isIsoDate(input.validFrom)) fail('THIRD_PARTY_PROFILE_DATE_INVALID', 'La vigencia debe ser una fecha AAAA-MM-DD')
  const reason = (input.reason ?? '').trim()

  if (!reason || reason.length > 300) fail('THIRD_PARTY_PROFILE_REASON_REQUIRED', 'Indica el motivo (máximo 300 caracteres)')
  // El régimen SIMPLE excluye a los grandes contribuyentes (art. 906 ET). [VALIDAR CONTADOR]
  if (input.simpleRegime && input.largeTaxpayer) fail('THIRD_PARTY_PROFILE_CONFLICT', 'Un gran contribuyente no puede estar en el régimen SIMPLE')

  return {
    vatResponsible: Boolean(input.vatResponsible),
    incResponsible: Boolean(input.incResponsible),
    largeTaxpayer: Boolean(input.largeTaxpayer),
    selfWithholder: Boolean(input.selfWithholder),
    simpleRegime: Boolean(input.simpleRegime),
    invoicingObligation: Boolean(input.invoicingObligation),
    validFrom: input.validFrom,
    reason
  }
}

/** Hasta cuántos años por delante se acepta una vigencia: un 2062 digitado por 2026 congelaría el perfil del tercero. */
const MAX_PROFILE_YEARS_AHEAD = 1

export function assertProfileDateReasonable (validFrom: string, today: string): void {
  const limit = `${Number(today.slice(0, 4)) + MAX_PROFILE_YEARS_AHEAD}-12-31`

  if (validFrom > limit) fail('THIRD_PARTY_PROFILE_DATE_TOO_FAR', `Revisa el año: la vigencia puede empezar como máximo el ${limit}`)
}

const FLAG_LABELS: ReadonlyArray<readonly [keyof TaxProfileFlags, string]> = [
  ['vatResponsible', 'IVA'], ['incResponsible', 'INC'], ['largeTaxpayer', 'GC'], ['selfWithholder', 'AR'], ['simpleRegime', 'SIMPLE'], ['invoicingObligation', 'factura']
]
const MAX_REASON = 300

/** La corrección se hace sobre la misma fila (una versión por fecha): el motivo guarda qué decía antes, desde cuándo y quién la registró. */
export function correctionReason (reason: string, previous: Pick<TaxProfileVersion, 'validFrom' | 'actorId'> & TaxProfileFlags): string {
  const flags = FLAG_LABELS.map(([key, label]) => `${label} ${previous[key] ? 'sí' : 'no'}`).join(', ')
  const trace = ` [Antes: desde ${previous.validFrom}, ${flags}, por ${previous.actorId}]`
  const room = MAX_REASON - trace.length

  if (reason.length > room) fail('THIRD_PARTY_PROFILE_REASON_REQUIRED', `Para corregir, el motivo admite máximo ${room} caracteres`)

  return `${reason}${trace}`
}

/** Versión vigente en `date` (AAAA-MM-DD): desde `validFrom` inclusive hasta `validTo` exclusive. */
export function profileAt<T extends { validFrom: string, validTo: string | null }> (versions: readonly T[], date: string): T | null {
  return versions.find(version => version.validFrom <= date && (version.validTo === null || version.validTo > date)) ?? null
}

/** Día civil de Colombia (America/Bogota) de un instante, como AAAA-MM-DD. */
export function bogotaDate (at: Date = new Date()): string {
  // Por partes: `format()` de en-CA depende del ICU del runtime (algunos devuelven "12/12/2026"),
  // y los asientos contables exigen YYYY-MM-DD (ACCOUNTING_INVALID_DATE).
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at)
  const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find(part => part.type === type)?.value ?? ''

  return `${get('year').padStart(4, '0')}-${get('month')}-${get('day')}`
}

export interface ThirdParty extends ThirdPartyData {
  id: string
  status: ThirdPartyStatus
  createdAt: string
  updatedAt: string
  createdBy: string
  currentProfile: TaxProfileVersion | null
}

const TAX_FILTERS = [
  'vatResponsible', 'notVatResponsible', 'incResponsible', 'largeTaxpayer', 'selfWithholder', 'simpleRegime', 'invoicingObligation'
] as const satisfies ReadonlyArray<keyof TaxProfileFlags | 'notVatResponsible'>
const SORT_FIELDS = ['displayName', 'name', 'docNumber', 'paymentTermDays'] as const

export interface ThirdPartySearch {
  search?: string | null
  role?: 'SUPPLIER' | 'CUSTOMER' | null
  status?: ThirdPartyStatus | null
  paymentTerm?: 'CASH' | 'CREDIT' | null
  taxFlag?: typeof TAX_FILTERS[number] | null
  sortBy?: typeof SORT_FIELDS[number] | null
  sortDirection?: 'ASC' | 'DESC' | null
  limit?: number | null
  offset?: number | null
}

export interface ThirdPartyPage {
  items: ThirdParty[]
  total: number
  activeTotal: number
  archivedTotal: number
}

/** GraphQL conserva los argumentos String. Solo las claves conocidas pueden usarse como columnas. */
export function validateThirdPartySearch (filter: ThirdPartySearch): ThirdPartySearch {
  if ((filter.role != null && !['SUPPLIER', 'CUSTOMER'].includes(filter.role)) ||
      (filter.status != null && !THIRD_PARTY_STATUSES.includes(filter.status)) ||
      (filter.paymentTerm != null && !['CASH', 'CREDIT'].includes(filter.paymentTerm)) ||
      (filter.taxFlag != null && !TAX_FILTERS.includes(filter.taxFlag)) ||
      (filter.sortBy != null && !SORT_FIELDS.includes(filter.sortBy)) ||
      (filter.sortDirection != null && !['ASC', 'DESC'].includes(filter.sortDirection))) {
    fail('THIRD_PARTY_FILTER_INVALID', 'Revisa los filtros y el orden de la consulta')
  }
  const search = (filter.search ?? '').trim().normalize('NFC').replace(/\s+/g, ' ')

  if (search.length > 200 || /[\u0000-\u001F\u007F]/.test(search)) {
    fail('THIRD_PARTY_FILTER_INVALID', 'Busca con un máximo de 200 caracteres de texto')
  }

  return { ...filter, search }
}

export interface ThirdPartyRepository {
  search: (filter: ThirdPartySearch, today: string) => Promise<ThirdPartyPage>
  findById: (id: string, today: string) => Promise<ThirdParty | null>
  create: (data: ThirdPartyData, profile: TaxProfileInput, actorId: string, today: string, id?: string) => Promise<ThirdParty>
  update: (id: string, data: ThirdPartyData, actorId: string, today: string, expectedUpdatedAt?: string | null) => Promise<ThirdParty>
  setStatus: (id: string, status: ThirdPartyStatus, actorId: string, today: string, confirmPending?: boolean) => Promise<ThirdParty>
  scheduleProfile: (id: string, profile: TaxProfileInput, actorId: string) => Promise<TaxProfileVersion[]>
  correctProfile: (id: string, versionId: string, profile: TaxProfileInput, actorId: string) => Promise<TaxProfileVersion[]>
  profiles: (id: string) => Promise<TaxProfileVersion[]>
}
