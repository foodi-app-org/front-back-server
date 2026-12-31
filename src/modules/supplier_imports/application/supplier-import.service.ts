import {
 documentKey, evaluateRow, type EvaluationContext, type IndexedPlace, sanitizeRaw
} from '../domain/evaluate-row'
import {
  ACTIONS, type CatalogParty, foldText, type ImportCapabilities, importFail, type ImportJobContext, type ImportSummary, type IssueLevel, type JobStatus, MAX_PAGE_SIZE,
  MAX_PATCHES_PER_CALL, MAX_ROWS_PER_APPEND, RAW_FIELDS, type RawField, type RawRow, type RowDecisions, type RowEvaluation, type RowKind, type RowResult, type RowState,
summarizeImport, type SummaryFacts, TERMINAL_STATUSES
} from '../domain/supplier-import'
import { buildImportReport, type ImportReport } from './import-files'

export interface ImportActor { id: string, name: string | null }

export interface ImportJobRecord {
  id: string
  status: JobStatus
  fileName: string
  totalRows: number
  processedRows: number
  failedRows: number
  summary: ImportSummary | null
  report: ImportReport | null
  error: string | null
  createdBy: string
  createdByName: string | null
  /** Quién confirmó y con qué capacidades se procesa. */
  context: ImportJobContext | null
  startedAt: Date | null
  confirmedAt: Date | null
  finishedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

/** Terminado con algo pendiente, o un reintento que se interrumpió (sigue validándose, ya confirmado). */
export const retryable = (job: Pick<ImportJobRecord, 'status' | 'confirmedAt'>): boolean =>
  job.status === 'COMPLETED_WITH_ERRORS' || job.status === 'FAILED' || (job.status === 'VALIDATING' && job.confirmedAt !== null)

export interface ImportRowRecord {
  id: string
  jobId: string
  rowNumber: number
  /** Clave de idempotencia de lo que la fila escribe al procesarse. */
  operationKey: string
  raw: RawRow
  decisions: RowDecisions
  evaluation: RowEvaluation
  thirdPartyId: string | null
  result: RowResult | null
  error: string | null
}

export interface RowFilter {
  kind?: RowKind | null
  state?: RowState | null
  issueLevel?: IssueLevel | null
  /** Municipio sin resolver, como lo muestra el resumen. */
  municipality?: string | null
  vatPending?: boolean | null
  search?: string | null
}
/** Selección interna: el filtro del usuario más criterios del servidor. */
export interface RowSelection extends RowFilter { ids?: readonly string[], documentKeys?: readonly string[], states?: readonly RowState[] }

export type RowPatch = { id: string } & RowChange
export interface RowChange {
  action?: string | null
  municipalityCode?: string | null
  /** Celdas corregidas; texto vacío = dejar vacía. */
  cells?: ReadonlyArray<{ field: string, value: string | null }> | null
}

/** Lo que la persona escribió o decidió en la fila; lo calculado no cuenta como cambio de otra persona. */
export const rowFingerprint = (record: Pick<ImportRowRecord, 'raw' | 'decisions'>): string => JSON.stringify([record.raw, record.decisions])

export interface ImportJobStore {
  createJob: (input: { idempotencyKey: string, fileName: string, actor: ImportActor }) => Promise<ImportJobRecord>
  getJob: (id: string) => Promise<ImportJobRecord | null>
  listJobs: (limit: number, offset: number) => Promise<{ items: ImportJobRecord[], total: number }>
  /** Reemplaza por número de fila; solo en PENDING y sin superar el máximo del trabajo. */
  appendRows: (jobId: string, rows: ReadonlyArray<{ rowNumber: number, raw: RawRow }>) => Promise<ImportJobRecord>
  /** PENDING → VALIDATING (o retoma una validación abandonada). */
  claimValidation: (jobId: string) => Promise<ImportJobRecord>
  updateJob: (jobId: string, patch: { status?: JobStatus, summary?: ImportSummary | null }, expected: readonly JobStatus[]) => Promise<ImportJobRecord>
  rowsAfter: (jobId: string, afterRowNumber: number, limit: number, selection?: RowSelection) => Promise<ImportRowRecord[]>
  listRows: (jobId: string, filter: RowFilter, limit: number, offset: number) => Promise<{ items: ImportRowRecord[], total: number }>
  /** Con `read` (huella de cada fila al leerla) no escribe nada y devuelve false si otra persona cambió alguna desde entonces. */
  saveRows: (jobId: string, rows: readonly ImportRowRecord[], expected: readonly JobStatus[], read: ReadonlyMap<string, string>) => Promise<boolean>
  documentKeys: (jobId: string) => Promise<Array<{ rowNumber: number, documentKey: string | null, skipped: boolean }>>
  summaryFacts: (jobId: string) => Promise<SummaryFacts[]>
  discard: (jobId: string) => Promise<ImportJobRecord>
  /** VALIDATING → QUEUED en una transacción; con `skipPending` las filas sin resolver quedan SKIPPED con motivo. */
  queue: (jobId: string, input: { context: ImportJobContext, skipPending: boolean }) => Promise<ImportJobRecord>
  cancel: (jobId: string) => Promise<ImportJobRecord>
  /** Trabajo terminado con errores → VALIDATING, para revalidar lo pendiente antes de reencolar. */
  reopen: (jobId: string) => Promise<ImportJobRecord>
  /** Cierra el reintento: lo que sigue sin poder procesarse queda FAILED con su motivo; sin filas listas, el trabajo vuelve a `restore`. */
  requeue: (jobId: string, input: { context: ImportJobContext, stillFailing: ReadonlyArray<{ id: string, error: string }>, restore: JobStatus }) => Promise<{ job: ImportJobRecord, ready: number }>
  /** Deshace un reintento que no llegó a reencolar. */
  abortRetry: (jobId: string, restore: JobStatus) => Promise<void>
  /** Cierra el trabajo con su reporte; una cancelación previa se respeta. */
  finish: (jobId: string, patch: { status: JobStatus, report: ImportReport, error: string | null }) => Promise<ImportJobRecord>
}

/** Lecturas del directorio SIEMPRE por conjuntos: nada de una consulta por fila. */
export interface SupplierDirectory {
  byDocNumbers: (docNumbers: readonly string[]) => Promise<CatalogParty[]>
  places: () => Promise<readonly IndexedPlace[]>
  userName: (userId: string) => Promise<string | null>
}

export interface ImportQueue { enqueue: (jobId: string) => void }

const CHUNK = 500
const MAX_ROW_ATTEMPTS = 5
/** Lo no guardado; BLOCKED y NEEDS_DECISION solo quedan en un trabajo confirmado si un reintento se interrumpió. */
const RETRY_STATES: readonly RowState[] = ['FAILED', 'READY', 'BLOCKED', 'NEEDS_DECISION']
const DRAFT: readonly JobStatus[] = ['PENDING']
const KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,80}$/

/** Aplica al borrador lo que envió el usuario. null/ausente = sin cambio; texto vacío = dejar vacío. */
export function applyChange (record: Pick<ImportRowRecord, 'raw' | 'decisions'>, change: RowChange): void {
  const cells = change.cells ?? []
  const before = documentKey(record.raw)
  const unknown = cells.find(({ field }) => !(RAW_FIELDS as readonly string[]).includes(field))

  if (unknown !== undefined) importFail('SUPPLIER_IMPORT_PATCH_INVALID', `El campo «${unknown.field}» no existe`)
  if (cells.length > 0) {
    const sent = sanitizeRaw(Object.fromEntries(cells.map(({ field, value }) => [field, value])))

    record.raw = { ...record.raw, ...Object.fromEntries(cells.map(({ field }) => [field, sent[field as RawField]])) }
    // Un municipio nuevo en la celda deja sin efecto el que se eligió para el texto anterior.
    if (cells.some(({ field }) => field === 'municipality' || field === 'department')) record.decisions = { ...record.decisions, municipalityCode: undefined }
    // Con otro documento la fila es otra persona: «actualizar» u «omitir» se decidió para el anterior.
    if (documentKey(record.raw) !== before) record.decisions = { ...record.decisions, action: undefined }
  }
  if (change.municipalityCode != null) {
    if (!/^\d{5}$/.test(change.municipalityCode)) importFail('SUPPLIER_IMPORT_PATCH_INVALID', 'El municipio no es válido')
    record.decisions = { ...record.decisions, municipalityCode: change.municipalityCode }
  }
  if (change.action != null) {
    const action = ACTIONS.find(item => item === change.action) ?? importFail('SUPPLIER_IMPORT_PATCH_INVALID', 'La acción no es válida')

    // CREATE es la decisión por defecto de una fila nueva: elegirla quita una omisión anterior.
    record.decisions = { ...record.decisions, action: action === 'CREATE' ? undefined : action }
  }
}

/**
 * Casos de uso de la importación de proveedores: el borrador (crear, subir, validar, decidir) y su paso a la cola.
 * Nada aquí escribe en el directorio; eso lo hace `SupplierImportProcessor`.
 */
export class SupplierImportService {
  constructor (
    private readonly store: ImportJobStore,
    private readonly directory: SupplierDirectory,
    private readonly queue: ImportQueue,
    private readonly today: () => string,
    /** Id determinista del proveedor de una fila (el mismo que usa el procesador). */
    private readonly ownId: (operationKey: string) => string,
    private readonly now: () => Date = () => new Date()
  ) {}

  async create (actor: ImportActor, input: { idempotencyKey: string, fileName: string }): Promise<ImportJobRecord> {
    const idempotencyKey = String(input.idempotencyKey ?? '').trim()
    const fileName = String(input.fileName ?? '').trim().replace(/[\u0000-\u001f]/g, '').slice(0, 255)

    if (!KEY_PATTERN.test(idempotencyKey)) importFail('SUPPLIER_IMPORT_INPUT_INVALID', 'La clave de la importación no es válida')
    if (fileName === '') importFail('SUPPLIER_IMPORT_INPUT_INVALID', 'Indica el nombre del archivo')

    return await this.store.createJob({ idempotencyKey, fileName, actor: await this.named(actor) })
  }

  async get (jobId: string): Promise<ImportJobRecord> {
    return await this.store.getJob(String(jobId)) ?? importFail('SUPPLIER_IMPORT_NOT_FOUND', 'La importación no existe')
  }

  /** Catálogo de municipios, para las listas de la plantilla. */
  async places (): Promise<readonly IndexedPlace[]> { return await this.directory.places() }

  async history (limit?: number | null, offset?: number | null): Promise<{ items: ImportJobRecord[], total: number }> {
    return await this.store.listJobs(Math.min(Math.max(Math.trunc(limit ?? 20), 1), 100), Math.max(Math.trunc(offset ?? 0), 0))
  }

  async append (jobId: string, rows: ReadonlyArray<Partial<RawRow> & { rowNumber: number }>): Promise<ImportJobRecord> {
    if (!Array.isArray(rows) || rows.length === 0) importFail('SUPPLIER_IMPORT_ROWS_EMPTY', 'No hay filas para agregar')
    if (rows.length > MAX_ROWS_PER_APPEND) importFail('SUPPLIER_IMPORT_TOO_MANY_ROWS', `Envía máximo ${MAX_ROWS_PER_APPEND} filas por lote`)
    const seen = new Set<number>()
    const entries = rows.map(input => {
      const { rowNumber } = input

      if (!Number.isInteger(rowNumber) || rowNumber < 1 || rowNumber > 10_000_000 || seen.has(rowNumber)) importFail('SUPPLIER_IMPORT_ROW_INVALID', `El número de fila ${String(rowNumber)} no es válido o está repetido en el lote`)
      seen.add(rowNumber)

      return { rowNumber, raw: sanitizeRaw(input) }
    })

    await this.get(jobId)

    return await this.store.appendRows(jobId, entries)
  }

  async rows (jobId: string, filter: RowFilter | null | undefined, limit?: number | null, offset?: number | null): Promise<{ items: ImportRowRecord[], total: number }> {
    await this.get(jobId)

    return await this.store.listRows(jobId, filter ?? {}, Math.min(Math.max(Math.trunc(limit ?? 50), 1), MAX_PAGE_SIZE), Math.max(Math.trunc(offset ?? 0), 0))
  }

  /** Clasifica TODO el trabajo por lotes, sin escribir en el directorio, y deja el resumen. */
  async validate (jobId: string): Promise<ImportJobRecord> {
    await this.get(jobId)
    const job = await this.store.claimValidation(jobId)

    try {
      await this.evaluate(job.id, {}, ['VALIDATING'])

      return await this.store.updateJob(job.id, { status: 'PENDING', summary: await this.summary(job.id) }, ['VALIDATING'])
    } catch (caught) {
      await this.store.updateJob(job.id, { status: 'PENDING' }, ['VALIDATING']).catch(() => undefined)
      throw caught
    }
  }

  async updateRows (jobId: string, patches: readonly RowPatch[]): Promise<ImportJobRecord> {
    if (!Array.isArray(patches) || patches.length === 0) importFail('SUPPLIER_IMPORT_PATCH_INVALID', 'No hay cambios para aplicar')
    if (patches.length > MAX_PATCHES_PER_CALL) importFail('SUPPLIER_IMPORT_PATCH_INVALID', `Envía máximo ${MAX_PATCHES_PER_CALL} filas por llamada`)
    const byId = new Map(patches.map(patch => [String(patch.id), patch]))

    if (byId.size !== patches.length) importFail('SUPPLIER_IMPORT_PATCH_INVALID', 'Hay filas repetidas en los cambios')
    await this.draft(jobId)
    const ids = [...byId.keys()]
    const found = await this.store.rowsAfter(jobId, 0, ids.length, { ids })

    if (found.length !== ids.length) importFail('SUPPLIER_IMPORT_ROW_NOT_FOUND', 'Alguna de las filas no existe en esta importación')
    const job = await this.change(jobId, { ids }, record => byId.get(record.id) ?? null)
    // «Usar esta fila» en un documento repetido omite las demás filas con ese documento.
    const chosen = found.filter(row => row.evaluation.kind === 'DUPLICATE_IN_FILE' && byId.get(row.id)?.action === 'CREATE').map(({ raw }) => documentKey(raw)).filter((key): key is string => key !== null)

    return chosen.length === 0 ? job : await this.change(jobId, { documentKeys: chosen }, record => (byId.has(record.id) ? null : { action: 'SKIP' }))
  }

  /** El mismo cambio a todas las filas del filtro (omitir, actualizar los que existen, un municipio repetido…). */
  async bulkUpdate (jobId: string, filter: RowFilter, change: RowChange): Promise<ImportJobRecord> {
    await this.draft(jobId)
    // Se valida una vez contra una fila vacía: un cambio inválido no deja nada a medias.
    applyChange({ raw: sanitizeRaw({}), decisions: {} }, change)

    return await this.change(jobId, filter, () => change)
  }

  async discard (jobId: string): Promise<ImportJobRecord> {
    await this.get(jobId)

    return await this.store.discard(jobId)
  }

  /**
   * Revalida TODO contra el directorio actual, exige los permisos de lo que se va a hacer y lo deja en cola.
   * Idempotente: un trabajo ya confirmado se devuelve tal cual, sin encolar otra vez.
   */
  async confirm (jobId: string, onlyValid: boolean, actor: ImportActor, capabilities: ImportCapabilities): Promise<ImportJobRecord> {
    const current = await this.get(jobId)

    if (current.confirmedAt !== null && current.status !== 'PENDING' && current.status !== 'VALIDATING') return current
    // Una carga a medias no se guarda: el resumen existe solo cuando el archivo completo se revisó.
    if (current.summary === null) importFail('SUPPLIER_IMPORT_NOT_REVIEWED', 'La carga del archivo quedó incompleta. Vuelve a cargarlo.')
    const job = await this.store.claimValidation(jobId)
    let queued = false

    try {
      await this.evaluate(job.id, {}, ['VALIDATING'])
      const fresh = await this.summary(job.id)

      await this.store.updateJob(job.id, { summary: fresh }, ['VALIDATING'])
      if (fresh.errorRows + fresh.decisionRows > 0 && !onlyValid) {
        importFail('SUPPLIER_IMPORT_HAS_PENDING', `Quedan ${fresh.errorRows} filas con errores y ${fresh.decisionRows} por decidir. Resuélvelas o confirma solo las filas válidas.`)
      }
      if (fresh.toCreate + fresh.toUpdate === 0) importFail('SUPPLIER_IMPORT_NOTHING_TO_PROCESS', 'No hay proveedores listos para guardar.')
      this.authorize(fresh, capabilities)
      await this.store.queue(job.id, { context: await this.contextOf(actor, capabilities), skipPending: onlyValid })
      queued = true
      const result = await this.store.updateJob(job.id, { summary: await this.summary(job.id) }, ['QUEUED', 'PROCESSING', ...TERMINAL_STATUSES])

      return result
    } catch (caught) {
      if (!queued) await this.store.updateJob(job.id, { status: 'PENDING' }, ['VALIDATING']).catch(() => undefined)
      throw caught
    } finally {
      if (queued) this.queue.enqueue(job.id)
    }
  }

  /** Detiene lo que aún no se procesó; lo ya guardado no se revierte. */
  async cancel (jobId: string): Promise<ImportJobRecord> {
    await this.get(jobId)
    const cancelled = await this.store.cancel(jobId)

    return await this.store.finish(jobId, { status: 'CANCELLED', report: buildImportReport(cancelled, await this.allRows(jobId), this.now()), error: null })
  }

  /** Reintenta lo que no se guardó, revalidado y CONSERVANDO lo confirmado: un alta nunca se convierte en actualización. */
  async retry (jobId: string, actor: ImportActor, capabilities: ImportCapabilities): Promise<ImportJobRecord> {
    const current = await this.get(jobId)

    if (!retryable(current)) importFail('SUPPLIER_IMPORT_NOT_RETRYABLE', 'Solo se reintentan importaciones terminadas con filas fallidas')
    const restore: JobStatus = current.status === 'VALIDATING' ? 'FAILED' : current.status
    const pending = await this.allRows(jobId, { states: RETRY_STATES })

    if (pending.length === 0) importFail('SUPPLIER_IMPORT_NOTHING_TO_RETRY', 'La importación no tiene filas fallidas para reintentar.')
    this.authorize({ toCreate: pending.filter(row => row.evaluation.action === 'CREATE').length, toUpdate: pending.filter(row => row.evaluation.action === 'UPDATE').length }, capabilities)
    const job = await this.store.reopen(jobId)
    let requeued = false

    try {
      const confirmed = new Map(pending.map(row => [row.id, row.evaluation]))

      await this.evaluate(job.id, { states: RETRY_STATES }, ['VALIDATING'], record => {
        record.decisions = { ...record.decisions, action: record.decisions.action ?? confirmed.get(record.id)?.action, confirmedKind: record.decisions.confirmedKind ?? confirmed.get(record.id)?.kind }
      })
      const stillFailing = (await this.allRows(jobId, { states: ['BLOCKED', 'NEEDS_DECISION'] })).map(row => ({
        id: row.id, error: row.evaluation.issues.find(({ level }) => level === 'ERROR')?.message ?? row.evaluation.issues.at(-1)?.message ?? 'La fila necesita una decisión: corrígela en el archivo y vuelve a importarla.'
      }))
      const { job: result, ready } = await this.store.requeue(job.id, { context: await this.contextOf(actor, capabilities), stillFailing, restore })

      requeued = true
      // Lo pendiente ya estaba igual en el directorio (alguien lo guardó a mano): no queda nada por hacer.
      if (ready === 0 && result.failedRows === 0) return await this.store.finish(jobId, { status: 'COMPLETED', report: buildImportReport(result, await this.allRows(jobId), this.now()), error: null })
      if (ready === 0) importFail('SUPPLIER_IMPORT_NOTHING_TO_RETRY', 'Las filas fallidas siguen sin poder guardarse. Revisa el motivo de cada una.')
      this.queue.enqueue(job.id)

      return result
    } catch (caught) {
      if (!requeued) await this.store.abortRetry(job.id, restore).catch(() => undefined)
      throw caught
    }
  }

  async allRows (jobId: string, selection: RowSelection = {}): Promise<ImportRowRecord[]> {
    await this.get(jobId)

    return await readAll(this.store, jobId, selection)
  }

  private authorize (plan: Pick<ImportSummary, 'toCreate' | 'toUpdate'>, capabilities: ImportCapabilities): void {
    const missing = [
      ...(plan.toCreate > 0 && !capabilities.createSuppliers ? ['crear proveedores'] : []),
      ...(plan.toUpdate > 0 && !capabilities.updateSuppliers ? ['actualizar proveedores'] : [])
    ]

    if (missing.length > 0) importFail('SUPPLIER_IMPORT_FORBIDDEN', `No tienes permiso para ${missing.join(' ni para ')}. No se guardó nada.`)
  }

  private async named (actor: ImportActor): Promise<ImportActor> {
    return { id: actor.id, name: actor.name ?? await this.directory.userName(actor.id) }
  }

  private async contextOf (actor: ImportActor, capabilities: ImportCapabilities): Promise<ImportJobContext> {
    return { actorId: actor.id, actorName: (await this.named(actor)).name, capabilities }
  }

  private async draft (jobId: string): Promise<void> {
    const { status } = await this.get(jobId)

    if (status === 'VALIDATING') importFail('SUPPLIER_IMPORT_BUSY', 'La importación se está validando. Espera un momento e inténtalo de nuevo.')
    if (status !== 'PENDING') importFail('SUPPLIER_IMPORT_NOT_EDITABLE', 'Esta importación ya no se puede modificar')
  }

  private async summary (jobId: string): Promise<ImportSummary> {
    return summarizeImport(await this.store.summaryFacts(jobId))
  }

  /** Aplica un cambio y vuelve a evaluar también las filas que comparten documento con las cambiadas (antes o después). */
  private async change (jobId: string, selection: RowSelection, changeFor: (record: ImportRowRecord) => RowChange | null): Promise<ImportJobRecord> {
    const touched = new Set<string>()
    const remember = (raw: RawRow): void => { const key = documentKey(raw)

 if (key !== null) touched.add(key) }
    // El filtro puede dejar de cumplirse al cambiar la fila: los identificadores se fijan antes de escribir.
    const ids = selection.ids ?? (await readAll(this.store, jobId, selection)).map(({ id }) => id)

    for (let start = 0; start < ids.length; start += CHUNK) {
      await this.evaluate(jobId, { ids: ids.slice(start, start + CHUNK) }, DRAFT, record => {
        remember(record.raw)
        const change = changeFor(record)

        if (change !== null) applyChange(record, change)
        remember(record.raw)
      })
    }
    const keys = [...touched]

    for (let start = 0; start < keys.length; start += CHUNK) await this.evaluate(jobId, { documentKeys: keys.slice(start, start + CHUNK) }, DRAFT)

    return await this.store.updateJob(jobId, { summary: await this.summary(jobId) }, DRAFT)
  }

  /** Evalúa las filas seleccionadas por lotes en orden de fila: una lectura del directorio y una escritura por lote. */
  private async evaluate (jobId: string, selection: RowSelection, expected: readonly JobStatus[], mutate?: (record: ImportRowRecord) => void): Promise<void> {
    const places = await this.directory.places()
    const placeCache: EvaluationContext['placeCache'] = new Map()
    const duplicates = new Map<string, number[]>()

    for (const { rowNumber, documentKey: key, skipped } of await this.store.documentKeys(jobId)) {
      if (key !== null && !skipped) duplicates.set(key, [...(duplicates.get(key) ?? []), rowNumber])
    }
    let after = 0
    let attempts = 0

    for (;;) {
      const records = await this.store.rowsAfter(jobId, after, CHUNK, selection)

      if (records.length === 0) return
      const read = new Map(records.map(record => [record.id, rowFingerprint(record)]))

      for (const record of records) mutate?.(record)
      const numbers = new Set(records.map(({ raw }) => documentKey(raw)?.split(':')[1]).filter((value): value is string => value !== undefined))
      const parties = await this.directory.byDocNumbers([...numbers])
      const context: EvaluationContext = {
        today: this.today(), places, duplicates, placeCache,
        parties: new Map(parties.map(party => [`${party.docType}:${party.docNumber}`, party])),
        sameNumber: new Map(parties.map(party => [party.docNumber, party]))
      }
      const evaluated = records.map(record => ({
        ...record, evaluation: evaluateRow({ rowNumber: record.rowNumber, raw: record.raw, decisions: record.decisions, ownId: this.ownId(record.operationKey) }, context)
      }))

      if (!await this.store.saveRows(jobId, evaluated, expected, read)) {
        // Otra persona guardó estas filas entretanto: se releen y el cambio se aplica sobre lo que ella dejó.
        if (++attempts >= MAX_ROW_ATTEMPTS) importFail('SUPPLIER_IMPORT_ROWS_CHANGED', 'Otra persona está cambiando estos proveedores ahora mismo. Espera un momento y vuelve a intentarlo.')
        continue
      }
      attempts = 0
      after = records[records.length - 1].rowNumber
      if (records.length < CHUNK) return
    }
  }
}

/** Todas las filas de una selección, por páginas. */
export async function readAll (store: Pick<ImportJobStore, 'rowsAfter'>, jobId: string, selection: RowSelection = {}): Promise<ImportRowRecord[]> {
  const rows: ImportRowRecord[] = []

  for (let after = 0; ;) {
    const page = await store.rowsAfter(jobId, after, CHUNK, selection)

    rows.push(...page)
    if (page.length < CHUNK) return rows
    after = page[page.length - 1].rowNumber
  }
}

export const municipalityKey = (text: string | null | undefined): string | null => foldText(text) || null
