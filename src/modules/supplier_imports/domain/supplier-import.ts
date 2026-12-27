import type {
 TaxProfileFlags, ThirdPartyInput, ThirdPartyStatus
} from '@modules/third_parties/domain/third-party'

/**
 * Importación masiva de proveedores: tipos y límites del dominio. Puro: sin Sequelize ni GraphQL.
 * El trabajo (job) es un borrador; nada de lo que se calcula aquí escribe en el directorio de proveedores.
 */
export class SupplierImportError extends Error {
  constructor (readonly code: string, message: string) {
    super(message)
    this.name = 'SupplierImportError'
  }
}

export const importFail = (code: string, message: string): never => { throw new SupplierImportError(code, message) }

export const MAX_ROWS_PER_APPEND = 500
export const MAX_ROWS_PER_JOB = 5_000
export const MAX_PATCHES_PER_CALL = 500
export const MAX_PAGE_SIZE = 200
/** Texto crudo que se conserva por celda; por encima del campo más largo (notas, 500), para que la incidencia siga saliendo. */
export const RAW_CELL_MAX = 600
/** Filas por lote del procesador: lotes cortos para no acaparar el único escritor de SQLite. */
export const PROCESS_BATCH = 25

export type JobStatus = 'PENDING' | 'VALIDATING' | 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'COMPLETED_WITH_ERRORS' | 'CANCELLED' | 'FAILED'
export const TERMINAL_STATUSES: readonly JobStatus[] = ['COMPLETED', 'COMPLETED_WITH_ERRORS', 'CANCELLED', 'FAILED']

/** ARCHIVED y CUSTOMER_ONLY son terceros que ya existen, pero no como proveedor activo. */
export type RowKind = 'NEW' | 'EXISTING' | 'ARCHIVED' | 'CUSTOMER_ONLY' | 'DUPLICATE_IN_FILE'
export type RowState = 'READY' | 'BLOCKED' | 'NEEDS_DECISION' | 'SKIPPED' | 'DONE' | 'FAILED'
export const ACTIONS = ['CREATE', 'UPDATE', 'SKIP'] as const
/** UPDATE en un archivado también lo restaura; en un cliente, también lo marca como proveedor. */
export type ImportAction = typeof ACTIONS[number]
export type IssueLevel = 'ERROR' | 'WARNING'
export interface Issue { level: IssueLevel, code: string, field: RawField | null, message: string }

export const FLAG_FIELDS = ['vatResponsible', 'incResponsible', 'largeTaxpayer', 'selfWithholder', 'simpleRegime', 'invoicingObligation'] as const satisfies ReadonlyArray<keyof TaxProfileFlags>
export const RAW_FIELDS = [
  'docType', 'docNumber', 'dv', 'name', 'tradeName', 'kind', 'email', 'phone', 'address', 'municipality', 'department', 'contactName', 'paymentTermDays', 'notes', ...FLAG_FIELDS
] as const
export type RawField = typeof RAW_FIELDS[number]
/** Celdas tal como llegaron del archivo (texto), sin interpretar. */
export type RawRow = Record<RawField, string | null>
export const EMPTY_RAW = Object.fromEntries(RAW_FIELDS.map(field => [field, null])) as RawRow

/** Decisiones explícitas del usuario; ausente = se aplica la decisión por defecto. */
export interface RowDecisions {
  action?: ImportAction
  municipalityCode?: string
  /** Solo reintentos: lo que el tercero era al confirmar. Archivado después, no se restaura sin que alguien lo pida. */
  confirmedKind?: RowKind
}

/** Datos del proveedor que trae la fila; null = la celda está vacía (nunca borra lo guardado). */
export type SupplierValues = Partial<Omit<ThirdPartyInput, 'isSupplier' | 'isCustomer'>>
export type UpdatableField = 'name' | 'tradeName' | 'kind' | 'email' | 'phone' | 'address' | 'municipalityCode' | 'contactName' | 'paymentTermDays' | 'notes'
export const UPDATABLE_FIELDS: readonly UpdatableField[] = ['name', 'tradeName', 'kind', 'email', 'phone', 'address', 'municipalityCode', 'contactName', 'paymentTermDays', 'notes']

export interface MunicipalityOption { code: string, name: string, department: string }

/** Tercero del comercio con el mismo documento que la fila. */
export interface CatalogParty extends Omit<ThirdPartyInput, 'dv'> {
  id: string
  status: ThirdPartyStatus
  updatedAt: string
  flags: TaxProfileFlags | null
}

export interface FieldChange { field: UpdatableField, from: string | null, to: string }

export interface RowEvaluation {
  kind: RowKind
  state: RowState
  action: ImportAction
  /** Datos interpretados, listos para guardar. */
  values: SupplierValues
  flags: TaxProfileFlags
  match: { id: string, name: string } | null
  changes: FieldChange[]
  issues: Issue[]
  municipalityLabel: string | null
  /** Municipio escrito en el archivo que espera decisión, y sus candidatos. */
  municipalityPending: string | null
  municipalityOptions: MunicipalityOption[]
  /** Proveedor nuevo con NIT que no dice si es responsable de IVA: se guardaría como no responsable. */
  vatPending: boolean
}

export interface RowResult { created: boolean, updated: boolean, restored: boolean }

export interface ImportSummary {
  totalRows: number
  newRows: number
  existingRows: number
  archivedRows: number
  customerRows: number
  duplicateRows: number
  errorRows: number
  decisionRows: number
  skippedRows: number
  toCreate: number
  toUpdate: number
  vatPendingRows: number
  unresolvedMunicipalities: Array<{ name: string, rows: number }>
}

export type SummaryFacts = Pick<RowEvaluation, 'kind' | 'state' | 'action' | 'municipalityPending' | 'vatPending'>

export function summarizeImport (facts: readonly SummaryFacts[]): ImportSummary {
  const count = (test: (fact: SummaryFacts) => boolean): number => facts.filter(test).length
  const pending = new Map<string, { name: string, rows: number }>()

  for (const { municipalityPending, state } of facts) {
    if (municipalityPending === null || state === 'SKIPPED') continue
    const key = foldText(municipalityPending)
    const entry = pending.get(key) ?? { name: municipalityPending, rows: 0 }

    entry.rows += 1
    pending.set(key, entry)
  }

  return {
    totalRows: facts.length,
    newRows: count(fact => fact.kind === 'NEW'),
    existingRows: count(fact => fact.kind === 'EXISTING'),
    archivedRows: count(fact => fact.kind === 'ARCHIVED'),
    customerRows: count(fact => fact.kind === 'CUSTOMER_ONLY'),
    duplicateRows: count(fact => fact.kind === 'DUPLICATE_IN_FILE'),
    errorRows: count(fact => fact.state === 'BLOCKED'),
    decisionRows: count(fact => fact.state === 'NEEDS_DECISION'),
    skippedRows: count(fact => fact.state === 'SKIPPED'),
    toCreate: count(fact => fact.state === 'READY' && fact.action === 'CREATE'),
    toUpdate: count(fact => fact.state === 'READY' && fact.action === 'UPDATE'),
    vatPendingRows: count(fact => fact.vatPending && fact.state !== 'SKIPPED'),
    unresolvedMunicipalities: [...pending.values()].sort((a, b) => a.name.localeCompare(b.name, 'es'))
  }
}

/** Sin tildes, mayúsculas ni signos: «Cédula de ciudadanía» → «cedula de ciudadania». */
export const foldText = (text: string | null | undefined): string =>
  String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Lo que el actor puede hacer al procesar; se calcula al confirmar con las políticas de las operaciones equivalentes. */
export interface ImportCapabilities { createSuppliers: boolean, updateSuppliers: boolean }
export interface ImportJobContext { actorId: string, actorName: string | null, capabilities: ImportCapabilities }
