import { normalizePlace } from '@modules/geolocations/domain/services/municipality-search'
import {
type DocumentType, type PersonKind, splitJoinedNit, ThirdPartyError, type ThirdPartyInput, validateTaxProfile, validateThirdParty
} from '@modules/third_parties/domain/third-party'

import {
  type CatalogParty, type FieldChange, FLAG_FIELDS, foldText, type Issue, type MunicipalityOption, RAW_CELL_MAX, RAW_FIELDS, type RawField, type RawRow,
  type RowDecisions, type RowEvaluation, type SupplierValues, UPDATABLE_FIELDS
} from './supplier-import'

const DOC_TYPE_WORDS: ReadonlyArray<readonly [DocumentType, readonly string[]]> = [
  ['NIT', ['nit', 'n i t', 'rut', '31']],
  ['CC', ['cc', 'c c', 'cedula', 'cedula de ciudadania', 'cedula ciudadania', '13']],
  ['CE', ['ce', 'c e', 'cedula de extranjeria', 'cedula extranjeria', '22']],
  ['TI', ['ti', 't i', 'tarjeta de identidad', '12']],
  ['PAS', ['pas', 'pasaporte', '41']],
  ['PEP', ['pep', 'permiso especial de permanencia', '47']],
  ['PPT', ['ppt', 'permiso por proteccion temporal', '48']],
  ['DIE', ['die', 'documento de identificacion extranjero', 'documento extranjero', '42']],
  ['NIT_EXT', ['nit ext', 'nit de otro pais', 'nit extranjero', '50']]
]
const KIND_WORDS: ReadonlyArray<readonly [PersonKind, readonly string[]]> = [
  ['JURIDICA', ['juridica', 'persona juridica', 'juridico', 'empresa', 'pj']],
  ['NATURAL', ['natural', 'persona natural', 'pn']]
]
const YES = ['si', 's', 'x', '1', 'true', 'verdadero', 'responsable', 'responsable de iva']
const NO = ['no', 'n', '0', 'false', 'falso', 'no responsable', 'no responsable de iva']
/** Rellenos con los que otros sistemas marcan una celda sin dato. */
const BLANK = /^(?:n\/?a|no aplica|sin datos?|-+|\.+)$/i
const lookup = <T>(words: ReadonlyArray<readonly [T, readonly string[]]>, text: string): T | null => words.find(([, list]) => list.includes(foldText(text)))?.[0] ?? null
const issue = (level: Issue['level'], code: string, field: RawField | null, message: string): Issue => ({ level, code, field, message })

/** Celdas del cliente: solo campos conocidos, sin caracteres de control y con tope de largo. */
export function sanitizeRaw (input: Partial<Record<RawField, unknown>>): RawRow {
  return Object.fromEntries(RAW_FIELDS.map(field => {
    const value = input[field]
    const clean = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : ''
    // Apóstrofo con que las hojas de cálculo (y nuestro CSV de filas fallidas) marcan «+57…» o «=…» como texto.
    const text = clean.replace(/^'(?=[=+\-@\d])/, '').slice(0, RAW_CELL_MAX)

    return [field, text === '' || BLANK.test(text) ? null : text]
  })) as RawRow
}

/** «900123456.0» → «900123456»: el decimal que algunos sistemas agregan al exportar números. */
const wholeNumber = (text: string): string => text.trim().replace(/^(\d+)[.,]0{1,2}$/, '$1')
/** NIT de empresa: 9 dígitos que empiezan por 8 o 9. */
const COMPANY_NIT = /^[89]\d{8}$/

interface ParsedDocument { docType: DocumentType | null, docNumber: string | null, dv: string | null, issues: Issue[] }

/**
 * Documento de la fila. Acepta el NIT como lo escriben las empresas («900.123.456-7» en una sola celda) y separa el
 * dígito de verificación; el backend de proveedores solo admite el número.
 */
export function parseDocument (raw: Pick<RawRow, 'docType' | 'docNumber' | 'dv'>): ParsedDocument {
  const issues: Issue[] = []
  let docType = raw.docType === null ? null : lookup(DOC_TYPE_WORDS, raw.docType)

  if (raw.docType !== null && docType === null) issues.push(issue('ERROR', 'DOC_TYPE_INVALID', 'docType', `«${raw.docType}» no es un tipo de documento. Usa NIT, CC, CE, TI, PAS, PEP, PPT, DIE o NIT_EXT.`))
  if (raw.docNumber === null) return { docType, docNumber: null, dv: null, issues: [...issues, issue('ERROR', 'DOC_NUMBER_REQUIRED', 'docNumber', 'Falta el número de documento.')] }

  // «NIT 900…» repite el tipo; en un pasaporte las letras son parte del número.
  const written = docType === null || docType === 'NIT' || docType === 'CC' ? wholeNumber(raw.docNumber).replace(/^(?:nit|c\.?c\.?)[\s.:]*(?=\d)/i, '') : wholeNumber(raw.docNumber)
  let docNumber = written.replace(/[\s.,]/g, '').replace(/[–—]/g, '-').toUpperCase().slice(0, 100)

  // Relleno de sistemas contables: 0900123456 es 900123456. Con ceros se crearía un segundo proveedor.
  if (docType === null || docType === 'NIT' || docType === 'CC' || docType === 'TI') docNumber = docNumber.replace(/^0+(?=\d{3})/, '')
  let dv = raw.dv === null ? null : wholeNumber(raw.dv).replace(/\D/g, '') || raw.dv

  if (/^\d+E\+\d+$/.test(docNumber)) {
    return { docType, docNumber: null, dv, issues: [...issues, issue('ERROR', 'DOC_NUMBER_SCIENTIFIC', 'docNumber', 'Excel guardó el documento en formato científico y se perdieron dígitos. Escríbelo completo.')] }
  }
  const joined = /^(\d{3,15})-(\d)$/.exec(docNumber)

  if (joined && (docType === 'NIT' || docType === null)) {
    docType = 'NIT'
    if (dv !== null && dv !== joined[2]) issues.push(issue('ERROR', 'DV_INVALID', 'dv', `El dígito de verificación de la columna (${dv}) no es el que trae el NIT (${joined[2]}).`))
    docNumber = joined[1]
    dv = joined[2]
  } else if (/^(?:[89]\d{9}|\d{11})$/.test(docNumber) && (docType === 'NIT' || docType === null)) {
    // Un NIT tiene 9 dígitos (empresas) o los de la cédula, hasta 10: el que sobra es el dígito de verificación, pegado.
    docType = 'NIT'
    const split = splitJoinedNit(docNumber)

    if (split) {
      issues.push(issue('WARNING', 'DV_SPLIT', 'docNumber', `Se separó el dígito de verificación: el NIT queda ${split.base}-${split.dv}.`))
      dv = split.dv
      docNumber = split.base
    } else issues.push(issue('ERROR', 'DOC_NUMBER_INVALID', 'docNumber', `El NIT tiene ${docNumber.length} dígitos y el último no es su dígito de verificación. Revísalo.`))
  } else if (/^\d{11,}$/.test(docNumber) && (docType === 'NIT' || docType === 'CC')) issues.push(issue('ERROR', 'DOC_NUMBER_INVALID', 'docNumber', 'El documento tiene más de 10 dígitos. Revísalo.'))
  if (docType === null && raw.docType === null) {
    if (COMPANY_NIT.test(docNumber)) docType = 'NIT'
    else if (/^\d{5,10}$/.test(docNumber)) {
      docType = 'CC'
      issues.push(issue('WARNING', 'DOC_TYPE_GUESSED', 'docType', 'El archivo no dice el tipo de documento: se toma como cédula (CC). Cámbialo si es un NIT.'))
    } else issues.push(issue('ERROR', 'DOC_TYPE_REQUIRED', 'docType', 'Indica el tipo de documento: NIT, CC, CE…'))
  }

  return { docType, docNumber, dv, issues }
}

/** Identidad de la fila para detectar repetidos; null si el documento aún no se entiende. */
export function documentKey (raw: Pick<RawRow, 'docType' | 'docNumber' | 'dv'>): string | null {
  const { docType, docNumber } = parseDocument(raw)

  return docType === null || docNumber === null ? null : `${docType}:${docNumber}`
}

export interface IndexedPlace extends MunicipalityOption { nameKey: string, fullKey: string, departmentKey: string, nameWords: string, words: string }
/** El catálogo agrega aclaraciones y saltos de línea: «Barranquilla (distrito Especial…)» es «Barranquilla». */
export const shortPlaceName = (name: string): string => name.replace(/\([^)]*\)?/g, ' ').replace(/\s+/g, ' ').trim()
export const indexPlaces = (places: readonly MunicipalityOption[]): IndexedPlace[] =>
  places.map(place => {
    const nameKey = normalizePlace(shortPlaceName(place.name))
    const fullKey = normalizePlace(place.name)
    const departmentKey = normalizePlace(place.department)

    return { code: place.code, name: place.name, department: place.department, nameKey, fullKey, departmentKey, nameWords: ` ${fullKey} `, words: ` ${fullKey} ${departmentKey} ` }
  })

const MAX_OPTIONS = 12
/** Ningún municipio se escribe con más: un texto así es otra columna asociada por error, y buscarlo saldría caro. */
const MAX_PLACE_TEXT = 80
/** El catálogo la nombra «Santa Fe de Bogotá» y además trae sus localidades: escrita de cualquier forma es 11001. */
const BOGOTA = /^(?:santa ?fe de )?bogota(?: d ?c| distrito capital)?(?: bogota(?: d ?c)?| cundinamarca)?$/

/**
 * Municipios que corresponden a lo escrito: por código DIVIPOLA, por nombre exacto y, si no hay, por palabras completas.
 * `sure` = se puede guardar sin preguntar; un parecido por palabras solo lo es si el departamento lo confirma.
 */
export function findMunicipalities (places: readonly IndexedPlace[], text: string, department: string | null): { options: MunicipalityOption[], sure: boolean } {
  const option = ({ code, name, department: owner }: IndexedPlace): MunicipalityOption => ({ code, name, department: owner })
  const result = (found: readonly IndexedPlace[], exact: boolean) => ({ options: found.slice(0, MAX_OPTIONS).map(option), sure: exact && found.length === 1 })
  const digits = wholeNumber(text).replace(/[.\-\s]/g, '')

  // Excel quita el cero inicial del código: 5001 es 05001.
  if (/^\d{4,5}$/.test(digits)) return result(places.filter(place => place.code === digits.padStart(5, '0')), true)
  if (text.length > MAX_PLACE_TEXT) return result([], false)
  const query = normalizePlace(text)
  const wanted = normalizePlace(department ?? '')

  if (query === '') return result([], false)
  if (BOGOTA.test(query)) return result(places.filter(place => place.code === '11001'), true)
  // De lo más a lo menos preciso: «Santander» no es Norte de Santander; «Guajira» es La Guajira; «Ant.» es Antioquia.
  const tests: Array<(key: string) => boolean> = [key => key === wanted, key => ` ${key} `.includes(` ${wanted} `), key => key.startsWith(wanted)]
  const inDepartment = wanted === '' ? [] : tests.reduce<readonly IndexedPlace[]>((found, test) => (found.length > 0 ? found : places.filter(place => test(place.departmentKey))), [])
  // Un departamento que no existe no descarta el municipio, pero tampoco deja guardarlo sin preguntar.
  const near = inDepartment.length === 0 ? places : inDepartment
  const trusted = wanted === '' || inDepartment.length > 0
  const exact = near.filter(place => place.nameKey === query || place.fullKey === query || `${place.nameKey} ${place.departmentKey}` === query)

  if (exact.length > 0) return result(exact, trusted)
  const partial = near.filter(place => place.nameWords.includes(` ${query} `))

  if (partial.length > 0) return result(partial, inDepartment.length > 0)
  const words = [...new Set(query.split(' '))].map(word => ` ${word} `)

  return result(near.filter(place => words.every(word => place.words.includes(word))), false)
}

const FIELD_OF_CODE: Readonly<Record<string, RawField>> = {
  THIRD_PARTY_KIND_INVALID: 'kind', THIRD_PARTY_DOCUMENT_TYPE_INVALID: 'docType', THIRD_PARTY_DOCUMENT_INVALID: 'docNumber', THIRD_PARTY_DV_INVALID: 'dv',
  THIRD_PARTY_NAME_INVALID: 'name', THIRD_PARTY_EMAIL_INVALID: 'email', THIRD_PARTY_PHONE_INVALID: 'phone', THIRD_PARTY_MUNICIPALITY_INVALID: 'municipality',
  THIRD_PARTY_TERM_INVALID: 'paymentTermDays'
}
const FIELD_OF_LABEL: Readonly<Record<string, RawField>> = {
  Correo: 'email', Teléfono: 'phone', 'Nombre comercial': 'tradeName', Dirección: 'address', Contacto: 'contactName', Notas: 'notes', Municipio: 'municipality'
}
/** Valor válido con el que se sigue revisando después de un campo con error. */
const SAFE: Readonly<Partial<Record<RawField, Partial<ThirdPartyInput>>>> = {
  kind: { kind: 'NATURAL' }, docType: { docType: 'CC' }, docNumber: { docNumber: '800197268', docType: 'NIT', dv: null }, dv: { dv: null }, name: { name: 'Sin nombre' }, email: { email: null },
  phone: { phone: null }, municipality: { municipalityCode: null }, paymentTermDays: { paymentTermDays: 0 }, tradeName: { tradeName: null }, address: { address: null },
  contactName: { contactName: null }, notes: { notes: null }
}

/** Todas las reglas de `validateThirdParty` (las del formulario), no solo la primera que falle. */
function domainIssues (input: ThirdPartyInput): Issue[] {
  const issues: Issue[] = []
  let probe = input

  for (let turn = 0; turn < RAW_FIELDS.length; turn += 1) {
    try {
      validateThirdParty(probe)

      return issues
    } catch (error) {
      if (!(error instanceof ThirdPartyError)) throw error
      const field = FIELD_OF_CODE[error.code] ?? FIELD_OF_LABEL[error.message.split(':')[0]] ?? null

      issues.push(issue('ERROR', error.code, field, `${error.message}.`))
      const safe = field === null ? undefined : SAFE[field]

      if (!safe) return issues
      probe = { ...probe, ...safe }
    }
  }

  return issues
}

/** Datos del proveedor tras aplicar la fila: una celda vacía conserva lo que ya estaba guardado. */
export const mergeSupplier = (party: Omit<CatalogParty, 'id' | 'status' | 'updatedAt' | 'flags'>, values: SupplierValues): ThirdPartyInput => {
  const merged: ThirdPartyInput = {
    kind: party.kind, docType: party.docType, docNumber: party.docNumber, name: party.name, tradeName: party.tradeName, email: party.email, phone: party.phone, address: party.address,
    municipalityCode: party.municipalityCode, contactName: party.contactName, paymentTermDays: party.paymentTermDays, notes: party.notes, isCustomer: party.isCustomer, isSupplier: true
  }

  for (const field of UPDATABLE_FIELDS) {
    const value = values[field]

    if (value !== null && value !== undefined) Object.assign(merged, { [field]: value })
  }

  return merged
}

/** Lo que cambiaría en el proveedor guardado. */
export function changesOf (party: CatalogParty, values: SupplierValues): FieldChange[] {
  return UPDATABLE_FIELDS.flatMap(field => {
    const next = values[field]

    if (next === null || next === undefined) return []
    const current = party[field] ?? null

    return String(current ?? '') === String(next) ? [] : [{ field, from: current === null ? null : String(current), to: String(next) }]
  })
}

export interface EvaluationContext {
  today: string
  places: readonly IndexedPlace[]
  parties: ReadonlyMap<string, CatalogParty>
  /** Terceros del comercio por número de documento, sin importar el tipo. */
  sameNumber: ReadonlyMap<string, CatalogParty>
  /** Filas del archivo no omitidas que comparten documento. */
  duplicates: ReadonlyMap<string, readonly number[]>
  /** Un archivo repite pocos municipios: cada texto se busca una vez por lote. */
  placeCache: Map<string, ReturnType<typeof findMunicipalities>>
}

export function evaluateRow (input: { rowNumber: number, raw: RawRow, decisions: RowDecisions, ownId: string }, context: EvaluationContext): RowEvaluation {
  const { raw, decisions } = input
  const { docType, docNumber, dv, issues } = parseDocument(raw)
  const key = docType === null || docNumber === null ? null : `${docType}:${docNumber}`
  const found = key === null ? null : context.parties.get(key) ?? null
  // El tercero que creó esta misma fila antes de una caída no es «otro que ya existía»: se retoma.
  const party = found !== null && found.id !== input.ownId ? found : null
  let kind: PersonKind | null = null

  if (raw.kind !== null) {
    kind = lookup(KIND_WORDS, raw.kind)
    if (kind === null) issues.push(issue('ERROR', 'KIND_INVALID', 'kind', `«${raw.kind}» no es un tipo de persona. Escribe Natural o Jurídica.`))
  } else if (party === null) kind = docType === 'NIT_EXT' || (docType === 'NIT' && COMPANY_NIT.test(docNumber ?? '')) ? 'JURIDICA' : 'NATURAL'

  let paymentTermDays: number | null = null

  if (raw.paymentTermDays !== null) {
    const term = foldText(raw.paymentTermDays)
    // Sobre el texto original: «-5» y «1.000» no son 5 ni 1 día.
    const days = /^(?:cr[eé]dito\s+)?(\d{1,3})(?:[.,]0{1,2})?\s*(?:d[ií]as?|d)?\.?$/i.exec(raw.paymentTermDays)

    if (term === 'contado' || term === 'de contado') paymentTermDays = 0
    else if (days) paymentTermDays = Number(days[1])
    else issues.push(issue('ERROR', 'TERM_INVALID', 'paymentTermDays', 'El plazo de pago es un número de días entre 0 y 365, o «Contado».'))
  }

  const flags = Object.fromEntries(FLAG_FIELDS.map(field => [field, false])) as unknown as RowEvaluation['flags']

  for (const field of FLAG_FIELDS) {
    const cell = raw[field]

    if (cell === null) continue
    if (YES.includes(foldText(cell))) flags[field] = true
    else if (!NO.includes(foldText(cell))) issues.push(issue('ERROR', 'FLAG_INVALID', field, `«${cell}» no es una respuesta. Escribe Sí o No.`))
  }

  // Municipio: el código elegido por la persona manda; si no, lo que se reconoce sin dudas.
  let municipality: MunicipalityOption | null = null
  let options: MunicipalityOption[] = []

  if (raw.municipality !== null) {
    if (decisions.municipalityCode) municipality = findMunicipalities(context.places, decisions.municipalityCode, null).options[0] ?? null
    if (municipality === null) {
      const cacheKey = JSON.stringify([raw.municipality, raw.department])
      const found = context.placeCache.get(cacheKey) ?? findMunicipalities(context.places, raw.municipality, raw.department)

      context.placeCache.set(cacheKey, found)
      options = found.options
      if (found.sure) municipality = options[0]
    }
  }
  const municipalityPending = raw.municipality !== null && municipality === null ? [raw.municipality, raw.department].filter(Boolean).join(', ') : null
  const values: SupplierValues = {
    kind: kind ?? undefined, docType: docType ?? undefined, docNumber: docNumber ?? undefined, dv, name: raw.name ?? undefined, tradeName: raw.tradeName, email: raw.email, phone: raw.phone,
    address: raw.address, municipalityCode: municipality?.code ?? null, contactName: raw.contactName, paymentTermDays, notes: raw.notes
  }
  const base = {
    values, flags, match: party === null ? null : { id: party.id, name: party.tradeName ?? party.name }, municipalityLabel: municipality === null ? null : `${municipality.name}, ${municipality.department}`,
    municipalityPending, municipalityOptions: municipalityPending === null ? [] : options, vatPending: false, changes: party === null ? [] : changesOf(party, values)
  }

  // «3001234567 - 3012223344» pasaría como un solo número.
  if ((raw.phone ?? '').replace(/\D/g, '').length > 15) issues.push(issue('ERROR', 'PHONE_MULTIPLE', 'phone', 'Escribe un solo teléfono.'))
  if (raw.name === null && party === null) issues.push(issue('ERROR', 'NAME_REQUIRED', 'name', 'Falta el nombre o la razón social.'))
  const known = issues.map(({ field }) => field)
  const candidate: ThirdPartyInput = party === null
    ? {
        ...values, kind: kind ?? 'NATURAL', docType: docType ?? 'CC', docNumber: docNumber ?? '', name: raw.name ?? '', isSupplier: true, isCustomer: false
      }
    : { ...mergeSupplier(party, values), dv }

  // Un campo que ya tiene su mensaje no se repite con el del dominio.
  issues.push(...domainIssues(candidate).filter(({ field }) => field === null || !known.includes(field)))

  if (decisions.action === 'SKIP') {
    return { ...base, kind: party === null ? 'NEW' : kindOf(party), state: 'SKIPPED', action: 'SKIP', issues }
  }
  const twins = key === null ? [] : (context.duplicates.get(key) ?? []).filter(rowNumber => rowNumber !== input.rowNumber)

  if (twins.length > 0) {
    issues.push(issue('WARNING', 'DUPLICATE_IN_FILE', 'docNumber', `El mismo documento está en ${twins.length === 1 ? 'la fila' : 'las filas'} ${twins.slice(0, 5).join(', ')}${twins.length > 5 ? '…' : ''}. Elige cuál usar.`))

    return { ...base, kind: 'DUPLICATE_IN_FILE', state: 'NEEDS_DECISION', action: 'SKIP', issues }
  }

  if (party !== null) {
    if (decisions.action === 'CREATE') {
      issues.push(issue('ERROR', 'ALREADY_EXISTS', 'docNumber', `Ya existe «${party.tradeName ?? party.name}» con ese documento.`))

      return { ...base, kind: kindOf(party), state: 'BLOCKED', action: 'CREATE', issues }
    }
    const stored = party.flags

    if (FLAG_FIELDS.some(field => raw[field] !== null && flags[field] !== (stored?.[field] ?? false))) {
      issues.push(issue('WARNING', 'TAX_PROFILE_KEPT', null, 'Las responsabilidades tributarias no se cambian al importar. Prográmalas desde la ficha del proveedor.'))
    }
    const rowKind = kindOf(party)
    const chosen = decisions.action === 'UPDATE'

    if (!chosen) {
      if (rowKind === 'EXISTING') return { ...base, kind: rowKind, state: 'SKIPPED', action: 'SKIP', issues }
      issues.push(rowKind === 'ARCHIVED'
        ? issue('WARNING', 'ARCHIVED', null, 'Este proveedor está archivado. ¿Lo restauras?')
        : issue('WARNING', 'CUSTOMER_ONLY', null, 'Ya lo tienes como cliente. ¿También es tu proveedor?'))

      return { ...base, kind: rowKind, state: 'NEEDS_DECISION', action: 'SKIP', issues }
    }
    if (rowKind === 'ARCHIVED' && decisions.confirmedKind !== undefined && decisions.confirmedKind !== 'ARCHIVED') {
      issues.push(issue('ERROR', 'ARCHIVED_SINCE', null, 'Alguien archivó este proveedor después de confirmar. Restáuralo si lo necesitas.'))
    }
    if (rowKind === 'EXISTING' && base.changes.length === 0 && municipalityPending === null && !issues.some(({ level }) => level === 'ERROR')) {
      return { ...base, kind: rowKind, state: 'SKIPPED', action: 'SKIP', issues: [...issues, issue('WARNING', 'NO_CHANGES', null, 'El archivo no trae nada distinto a lo guardado.')] }
    }

    return settle({ ...base, kind: rowKind, action: 'UPDATE', issues })
  }

  const other = docNumber === null ? null : context.sameNumber.get(docNumber) ?? null

  if (other !== null && other.id !== input.ownId) issues.push(issue('WARNING', 'SAME_NUMBER', 'docType', `Ya tienes a «${other.tradeName ?? other.name}» con ese número y otro tipo de documento (${other.docType}).`))
  if (decisions.action === 'UPDATE') issues.push(issue('ERROR', 'NOT_FOUND', 'docNumber', 'El proveedor que se iba a actualizar ya no existe.'))
  try {
    validateTaxProfile({ ...flags, validFrom: context.today, reason: 'Importación' })
  } catch (error) {
    if (!(error instanceof ThirdPartyError)) throw error
    issues.push(issue('ERROR', error.code, 'simpleRegime', `${error.message}.`))
  }
  const vatPending = raw.vatResponsible === null && docType === 'NIT'

  if (vatPending) issues.push(issue('WARNING', 'VAT_UNKNOWN', 'vatResponsible', 'No dice si responde por IVA: quedará como no responsable y no podrás registrar IVA en sus facturas.'))

  return settle({ ...base, vatPending, kind: 'NEW', action: 'CREATE', issues })
}

const kindOf = (party: CatalogParty): 'EXISTING' | 'ARCHIVED' | 'CUSTOMER_ONLY' => party.status === 'ARCHIVED' ? 'ARCHIVED' : party.isSupplier ? 'EXISTING' : 'CUSTOMER_ONLY'

/** Estado final de una fila que se va a guardar: con error se bloquea; con un municipio dudoso espera respuesta. */
function settle (evaluation: Omit<RowEvaluation, 'state'>): RowEvaluation {
  const { issues, municipalityPending, municipalityOptions } = evaluation
  const pending = municipalityPending === null
    ? []
    : [issue('WARNING', 'MUNICIPALITY_PENDING', 'municipality', municipalityOptions.length > 0 ? `No es seguro qué municipio es «${municipalityPending}»: ¿${municipalityOptions.slice(0, 3).map(({ name, department }) => `${name} (${department})`).join(', ')}${municipalityOptions.length > 3 ? '…' : ''}?` : `No encontramos el municipio «${municipalityPending}». Elígelo o déjalo vacío.`)]
  const state = issues.some(({ level }) => level === 'ERROR') ? 'BLOCKED' : pending.length > 0 ? 'NEEDS_DECISION' : 'READY'

  return { ...evaluation, state, issues: [...issues, ...pending] }
}
