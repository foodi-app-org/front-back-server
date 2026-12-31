import { createHash } from 'node:crypto'

import { minor } from 'exact-cart-totals'
import { MAX_LINES } from '@modules/purchases/domain/purchase-order'
import { SUPPLIER_DOC_KINDS } from '@modules/purchases/domain/supplier-invoice'
import type { TaxProfile } from '@modules/taxes/domain/tax-profile'

import {
  buildCatalogIndex, buildCategoryIndex, buildCodeIndex, buildSupplierIndex, type CodeIndex, evaluateRow,
type EvaluationContext
} from '../domain/evaluate-row'
import {
 type DecimalConvention, detectDecimalConvention, formatBasisPoints, parsePercentToBasisPoints
} from '../domain/money'
import { normalizeRow, sanitizeRaw } from '../domain/normalize-row'
import {
  ADJUST_REASON_MAX, CAPABILITY_LABELS, type CatalogCategory, type CatalogProduct, type CatalogSupplier, CLEARABLE_FIELDS, type CostLayer, DECISION_KEYS, DOCUMENT_KEY_MAX,
  foldName, type ImportAction, type ImportCapabilities, type ImportCapability, type ImportDocument, importFail, type ImportField, type ImportJobContext, type IssueLevel, type JobStatus,
  MAX_PAGE_SIZE, MAX_PATCHES_PER_CALL, MAX_ROWS_PER_APPEND, type NormalizedRow, type ProfitStatus, PURCHASE_DESTINATIONS, type QuantityMode, RAW_TEXT_FIELDS,
  type RawRow, requiredCapabilities, type RowDecisions, type RowEvaluation, type RowKind, type RowResult, type RowState, type StockMode, TERMINAL_STATUSES, warning
} from '../domain/product-import'
import {
 type ImportSummary, summarizeImport,type SummaryFacts
} from '../domain/profitability'
import { buildImportReport, type ImportReport } from './import-report'
import { purchaseLineOf } from './purchase-lines'

export interface ImportActor {
  id: string
  name: string | null
  /** Puede fijar la fiscalidad de un producto (criterio de la configuración del comercio). */
  canManageTax: boolean
}

export interface ImportJobRecord {
  id: string
  status: JobStatus
  fileName: string
  idempotencyKey: string
  totalRows: number
  processedRows: number
  failedRows: number
  moneyConvention: DecimalConvention
  summary: ImportSummary | null
  documents: ImportDocument[]
  report: ImportReport | null
  error: string | null
  createdBy: string
  createdByName: string | null
  validatedAt: Date | null
  /** Quién confirmó y con qué capacidades se procesa. */
  context: ImportJobContext | null
  startedAt: Date | null
  confirmedAt: Date | null
  finishedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

export interface ImportRowRecord {
  id: string
  jobId: string
  rowNumber: number
  /** Clave de idempotencia de las escrituras de la fila al procesarla. */
  operationKey: string
  raw: RawRow
  row: NormalizedRow
  decisions: RowDecisions
  evaluation: RowEvaluation
  /** Huella de datos + decisiones de la última validación. */
  validatedHash: string | null
  productId: string | null
  /** Lo que la fila produjo al procesarse. */
  result: RowResult | null
  error: string | null
}

export type ExistingDecision = 'ANY' | 'STOCK' | 'PRICE'

export interface RowFilter {
  kind?: RowKind | null
  state?: RowState | null
  issueLevel?: IssueLevel | null
  /** Preguntas pendientes sobre productos que ya existen. */
  existingDecision?: ExistingDecision | null
  /** Filas cuya categoría no existe y espera decisión. */
  unresolvedCategory?: boolean | null
  profitStatus?: ProfitStatus | null
  stockMode?: StockMode | null
  category?: string | null
  supplier?: string | null
  search?: string | null
}
/** Selección interna de filas: el filtro del usuario más criterios del servidor. */
export interface RowSelection extends RowFilter {
  ids?: readonly string[]
  states?: readonly RowState[]
  /** Excluye las filas CREATE cuyo producto ya creó el trabajo (esas retoman, no se revalidan). */
  withoutProduct?: boolean
}

/** Lo que la persona escribió o decidió en la fila; lo calculado no cuenta como cambio de otra persona. */
export const rowFingerprint = (record: Pick<ImportRowRecord, 'raw' | 'decisions'>): string => JSON.stringify([record.raw, record.decisions])
const MAX_ROW_ATTEMPTS = 5

export interface NewImportRow { rowNumber: number, raw: RawRow, row: NormalizedRow }

/** Persistencia del borrador. Cada método es atómico; un trabajo de otro comercio no existe. */
export interface DraftImportJobStore {
  createJob: (input: { idempotencyKey: string, fileName: string, actorId: string, actorName: string | null }) => Promise<ImportJobRecord>
  getJob: (id: string) => Promise<ImportJobRecord | null>
  listJobs: (limit: number, offset: number) => Promise<{ items: ImportJobRecord[], total: number }>
  /** Reemplaza por número de fila; solo en PENDING y sin superar el máximo de filas del trabajo. */
  appendRows: (jobId: string, rows: readonly NewImportRow[]) => Promise<ImportJobRecord>
  /** PENDING → VALIDATING (o retoma una validación abandonada). */
  claimValidation: (jobId: string) => Promise<ImportJobRecord>
  updateJob: (jobId: string, patch: Partial<Pick<ImportJobRecord, 'status' | 'summary' | 'documents' | 'moneyConvention' | 'validatedAt' | 'finishedAt'>>, expected: readonly JobStatus[]) => Promise<ImportJobRecord>
  rowsAfter: (jobId: string, afterRowNumber: number, limit: number, selection?: RowSelection) => Promise<ImportRowRecord[]>
  listRows: (jobId: string, filter: RowFilter, limit: number, offset: number) => Promise<{ items: ImportRowRecord[], total: number }>
  /** Con `read` (huella de cada fila al leerla) no escribe nada y devuelve false si otra persona cambió alguna desde entonces. */
  saveRows: (jobId: string, rows: readonly ImportRowRecord[], expected: readonly JobStatus[], read?: ReadonlyMap<string, string>) => Promise<boolean>
  codeProjection: (jobId: string) => Promise<Array<{ rowNumber: number, barcode: string | null, sku: string | null, salePrice: string | null, unitCost: string | null }>>
  summaryFacts: (jobId: string) => Promise<SummaryFacts[]>
  discard: (jobId: string) => Promise<ImportJobRecord>
}

export interface ImportJobStore extends DraftImportJobStore {
  /** VALIDATING → QUEUED en una transacción; con `skipPending` las filas sin resolver quedan SKIPPED con motivo. */
  queue: (jobId: string, input: { context: ImportJobContext, moneyConvention: DecimalConvention, skipPending: boolean }) => Promise<ImportJobRecord>
  /** QUEUED/PROCESSING → CANCELLED; las filas que no se procesaron quedan SKIPPED. */
  cancel: (jobId: string) => Promise<ImportJobRecord>
  /** Trabajo terminado con fallidas → VALIDATING, para revalidarlas antes de reencolar. */
  reopen: (jobId: string) => Promise<ImportJobRecord>
  /** Cierra el reintento: filas FAILED con producto → READY; las que siguen sin poder procesarse → FAILED con su motivo. */
  requeue: (jobId: string, input: { context: ImportJobContext, stillFailing: ReadonlyArray<{ id: string, error: string }>, restore: JobStatus }) => Promise<{ job: ImportJobRecord, ready: number }>
  /** Deshace un reintento que no llegó a reencolar: las filas revalidadas vuelven a FAILED y el trabajo a `restore`. */
  abortRetry: (jobId: string, restore: JobStatus) => Promise<void>
  /** Cierra el trabajo con su reporte; una cancelación previa se respeta. */
  finish: (jobId: string, patch: { status: JobStatus, report: ImportReport, error: string | null }) => Promise<ImportJobRecord>
}

/** Cola del procesador: avisa que un trabajo quedó listo. */
export interface ImportQueue { enqueue: (jobId: string) => void }

export interface CatalogLookup {
  barcodes: readonly string[]
  skus: readonly string[]
  nameKeys: readonly string[]
  productIds: readonly string[]
  /** Referencias de proveedor, plegadas. */
  supplierSkus: readonly string[]
}

/** Lecturas del catálogo SIEMPRE por conjuntos: nada de una consulta por fila. */
export interface ImportCatalogReader {
  lookup: (keys: CatalogLookup) => Promise<{ products: CatalogProduct[], links: Array<{ supplierId: string, supplierSku: string, productId: string }> }>
  layers: (productIds: readonly string[]) => Promise<Map<string, CostLayer>>
  categories: () => Promise<CatalogCategory[]>
  suppliers: () => Promise<CatalogSupplier[]>
  taxProfile: () => Promise<TaxProfile>
  /** Nombre visible de quien crea el trabajo; null si no se conoce. */
  userName: (userId: string) => Promise<string | null>
  /** Vista previa tributaria de la factura con las MISMAS reglas del registro manual (no escribe). */
  purchaseTaxPreview: (input: PurchaseTaxPreviewInput) => Promise<PurchaseTaxPreviewResult>
}

export interface PurchaseTaxPreviewInput {
  thirdPartyId: string
  docKind: string
  issueDate: string
  lines: Array<{ key: string, qty: number, unitPrice: string, taxCode: string | null, taxAmount: string | null, destination: string | null }>
}
export interface PurchaseTaxPreviewResult {
  lines: Array<{ key: string, issue: string | null, destinationRequired: boolean, base: string, nonRecoverable: string }>
}

export interface ImportSettings {
  targetMarginBps: () => Promise<bigint | null>
  setTargetMargin: (percent: string | null, actorId: string) => Promise<void>
}

export type RowPatch = { id: string, clearFields?: readonly string[] | null } & Partial<Record<typeof RAW_TEXT_FIELDS[number], string | null>> & { quantity?: number | null } & RowDecisions
export type BulkPatch = { filter: RowFilter, useSuggestedMatch?: boolean | null, taxCode?: string | null, purchaseTaxCode?: string | null, costIncludesTax?: string | null, category?: string | null, supplier?: string | null, clearFields?: readonly string[] | null } & RowDecisions

const CHUNK = 500
/** Mensajes de las incidencias de la vista previa tributaria de compras (mismas reglas que el registro manual). */
const PURCHASE_ISSUE_TEXT: Readonly<Record<string, string>> = {
  PURCHASE_TAX_SUPPLIER_NOT_RESPONSIBLE: 'el proveedor no es responsable de IVA y no puede cobrarlo en su factura. Elige un IVA de compra sin impuesto, o corrige el proveedor y vuelve a guardar la factura',
  PURCHASE_TAX_MISMATCH: 'el impuesto declarado no coincide con la tarifa vigente (diferencia mayor a $1)',
  PURCHASE_LINE_TAX_INVALID: 'el impuesto de compra no es válido',
  PURCHASE_LINE_PRICE_INVALID: 'el costo no es válido',
  PURCHASE_LINE_QTY_INVALID: 'la cantidad no es válida',
  PURCHASE_LINE_TAX_AMOUNT_INVALID: 'el impuesto declarado no es válido',
  PURCHASE_LINE_DESTINATION_INVALID: 'la destinación no es válida'
}
const DRAFT: readonly JobStatus[] = ['PENDING']
const KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,80}$/
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const MAX_DOCUMENTS = 200
const unique = (values: Iterable<string | null | undefined>): string[] => [...new Set([...values].filter((value): value is string => typeof value === 'string' && value !== ''))]
const validDate = (text: string): boolean => DATE_PATTERN.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) && new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) === text
const hashOf = (row: NormalizedRow, decisions: RowDecisions): string => createHash('sha256').update(JSON.stringify([row, decisions])).digest('hex')

/** Evaluación de una fila recién subida, antes de validar: nada se procesa hasta que el trabajo se valide. */
export const unvalidated = (): RowEvaluation => ({
  kind: 'NEW', state: 'NEEDS_DECISION', action: 'SKIP', stockMode: 'NONE', quantityMode: 'ADD', updateFields: [], matchProductId: null, matches: [],
  categoryId: null, createCategory: false, supplierId: null, linkSupplier: false, documentKey: null, adjustReason: null, currentStock: null,
  resultingStock: null, unitsIn: 0, issues: [], profit: null, unresolvedCategory: null, unresolvedSupplier: null
})

/**
 * Aplica al borrador lo que envió el usuario. null/ausente = sin cambio; texto vacío o `clearFields` = dejar vacío.
 * Devuelve true si cambió el código de barras o la referencia (obliga a recalcular duplicados del archivo).
 */
export function applyPatch (record: Pick<ImportRowRecord, 'raw' | 'decisions'>, patch: Omit<RowPatch, 'id'>): boolean {
  let identity = false
  const raw = { ...record.raw }
  const decisions: RowDecisions = { ...record.decisions }
  const clear = patch.clearFields ?? []
  const unknown = clear.find(field => !(CLEARABLE_FIELDS as readonly string[]).includes(field))

  if (unknown !== undefined) importFail('PRODUCT_IMPORT_PATCH_INVALID', `No se puede vaciar el campo «${unknown}»`)

  const cells = sanitizeRaw(patch)

  for (const field of RAW_TEXT_FIELDS) {
    const sent = patch[field]

    if (clear.includes(field) || sent === '' || (typeof sent === 'string' && sent.trim() === '')) raw[field] = null
    else if (sent !== undefined && sent !== null) raw[field] = cells[field] ?? null
    else continue
    if (field === 'barcode' || field === 'sku' || field === 'name') identity = true
  }
  if (clear.includes('quantity') || (patch.quantity !== undefined && patch.quantity !== null)) delete raw.quantityText
  if (clear.includes('quantity')) raw.quantity = null
  else if (patch.quantity !== undefined && patch.quantity !== null) raw.quantity = cells.quantity

  const text = (value: string | null | undefined, max: number): string | null | undefined => {
    if (value === undefined || value === null) return undefined
    const trimmed = value.trim()

    if (trimmed.length > max) importFail('PRODUCT_IMPORT_PATCH_INVALID', `El texto no puede tener más de ${max} caracteres`)

    return trimmed === '' ? null : trimmed
  }

  if (patch.action != null) decisions.action = patch.action
  if (patch.stockMode != null) decisions.stockMode = patch.stockMode
  if (patch.quantityMode != null) {
    decisions.quantityMode = patch.quantityMode
    // Cambiar el modo de cantidad devuelve el movimiento a automático (SET menor → ADJUST), salvo que se indique.
    if (patch.stockMode == null) decisions.stockMode = null
  }
  if (patch.updateFields != null) decisions.updateFields = [...new Set(patch.updateFields)] as ImportField[]
  if (patch.createCategory != null) decisions.createCategory = patch.createCategory
  if (patch.linkSupplier != null) decisions.linkSupplier = patch.linkSupplier
  if (patch.purchaseDestination != null) {
    if (!(PURCHASE_DESTINATIONS as readonly string[]).includes(patch.purchaseDestination)) importFail('PRODUCT_IMPORT_PATCH_INVALID', 'La destinación de la compra no es válida')
    decisions.purchaseDestination = patch.purchaseDestination
  }
  if (clear.includes('purchaseDestination')) decisions.purchaseDestination = null
  const ids: Array<['matchProductId' | 'categoryId' | 'supplierId', number]> = [['matchProductId', 36], ['categoryId', 36], ['supplierId', 36]]

  for (const [key, max] of ids) {
    const value = text(patch[key], max)

    if (value !== undefined) decisions[key] = value
  }
  const documentKey = text(patch.documentKey, DOCUMENT_KEY_MAX)

  if (documentKey !== undefined) decisions.documentKey = documentKey
  const adjustReason = text(patch.adjustReason, ADJUST_REASON_MAX)

  if (adjustReason !== undefined) decisions.adjustReason = adjustReason
  for (const key of ['matchProductId', 'categoryId', 'supplierId', 'documentKey', 'adjustReason'] as const) if (clear.includes(key)) decisions[key] = null

  // «Es un producto nuevo» descarta el producto elegido; elegir un producto descarta «es nuevo».
  if (patch.action === 'CREATE') decisions.matchProductId = null
  else if (patch.matchProductId != null && patch.action == null && decisions.matchProductId && decisions.action === 'CREATE') decisions.action = null
  // Una categoría elegida a mano sustituye a «crear la categoría».
  if (patch.categoryId != null && patch.createCategory == null && decisions.categoryId) decisions.createCategory = null

  record.raw = raw
  record.decisions = Object.fromEntries(DECISION_KEYS.filter(key => decisions[key] != null).map(key => [key, decisions[key]])) as RowDecisions

  return identity
}

interface References {
  categories: ReturnType<typeof buildCategoryIndex>
  suppliers: ReturnType<typeof buildSupplierIndex>
  taxProfile: TaxProfile
  targetMarginBps: bigint | null
}

export interface ImportTemplateData { categories: string[], suppliers: string[] }

/**
 * Casos de uso del borrador de importación (parte 1): crear, subir filas, validar, decidir y resumir.
 * Nada aquí escribe en productos, existencias, kardex, compras ni contabilidad.
 */
export class ProductImportService {
  constructor (
    private readonly store: DraftImportJobStore | ImportJobStore,
    private readonly catalog: ImportCatalogReader,
    private readonly settings: ImportSettings,
    private readonly queue: ImportQueue | null = null,
    private readonly now: () => Date = () => new Date()
  ) {}

  private processingStore (): ImportJobStore {
    if ('queue' in this.store) return this.store

    return importFail('PRODUCT_IMPORT_NOT_AVAILABLE', 'Esta función de la importación aún no está disponible')
  }

  async create (actor: ImportActor, input: { idempotencyKey: string, fileName: string }): Promise<ImportJobRecord> {
    const key = String(input.idempotencyKey ?? '').trim()
    const fileName = String(input.fileName ?? '').trim().replace(/[\u0000-\u001f]/g, '').slice(0, 255)

    if (!KEY_PATTERN.test(key)) importFail('PRODUCT_IMPORT_INPUT_INVALID', 'La clave de la importación no es válida')
    if (fileName === '') importFail('PRODUCT_IMPORT_INPUT_INVALID', 'Indica el nombre del archivo')

    // La misma clave devuelve el mismo trabajo con su estado real, sea o no un borrador todavía.
    return await this.store.createJob({ idempotencyKey: key, fileName, actorId: actor.id, actorName: actor.name ?? await this.catalog.userName(actor.id) })
  }

  async get (jobId: string): Promise<ImportJobRecord> {
    return await this.store.getJob(String(jobId)) ?? importFail('PRODUCT_IMPORT_NOT_FOUND', 'La importación no existe')
  }

  async history (limit?: number | null, offset?: number | null): Promise<{ items: ImportJobRecord[], total: number }> {
    return await this.store.listJobs(Math.min(Math.max(Math.trunc(limit ?? 20), 1), 100), Math.max(Math.trunc(offset ?? 0), 0))
  }

  async append (jobId: string, rows: ReadonlyArray<Partial<RawRow> & { rowNumber: number }>): Promise<ImportJobRecord> {
    if (!Array.isArray(rows) || rows.length === 0) importFail('PRODUCT_IMPORT_ROWS_EMPTY', 'No hay filas para agregar')
    if (rows.length > MAX_ROWS_PER_APPEND) importFail('PRODUCT_IMPORT_TOO_MANY_ROWS', `Envía máximo ${MAX_ROWS_PER_APPEND} filas por lote`)
    const seen = new Set<number>()
    const entries = rows.map(input => {
      const rowNumber = input.rowNumber

      if (!Number.isInteger(rowNumber) || rowNumber < 1 || rowNumber > 10_000_000 || seen.has(rowNumber)) importFail('PRODUCT_IMPORT_ROW_INVALID', `El número de fila ${String(rowNumber)} no es válido o está repetido en el lote`)
      seen.add(rowNumber)
      const raw = sanitizeRaw(input)

      // Los códigos quedan normalizados desde ya (para detectar repetidos); los montos se leen al validar.
      return { rowNumber, raw, row: normalizeRow(raw, null).row }
    })

    await this.get(jobId)

    return await this.store.appendRows(jobId, entries)
  }

  async rows (jobId: string, filter: RowFilter | null | undefined, limit?: number | null, offset?: number | null): Promise<{ items: ImportRowRecord[], total: number }> {
    await this.get(jobId)

    return await this.store.listRows(jobId, filter ?? {}, Math.min(Math.max(Math.trunc(limit ?? 50), 1), MAX_PAGE_SIZE), Math.max(Math.trunc(offset ?? 0), 0))
  }

  /** Valida y clasifica TODO el trabajo por lotes, sin escribir en el catálogo, y deja el resumen. */
  async validate (jobId: string, actor: ImportActor): Promise<ImportJobRecord> {
    await this.get(jobId)
    const job = await this.store.claimValidation(jobId)

    try {
      const fresh = await this.revalidate(job, actor)

      return await this.store.updateJob(job.id, { status: 'PENDING', moneyConvention: fresh.convention, validatedAt: this.now(), summary: fresh.summary }, ['VALIDATING'])
    } catch (caught) {
      await this.store.updateJob(job.id, { status: 'PENDING' }, ['VALIDATING']).catch(() => undefined)
      throw caught
    }
  }

  async updateRows (jobId: string, patches: readonly RowPatch[], actor: ImportActor): Promise<ImportJobRecord> {
    if (!Array.isArray(patches) || patches.length === 0) importFail('PRODUCT_IMPORT_PATCH_INVALID', 'No hay cambios para aplicar')
    if (patches.length > MAX_PATCHES_PER_CALL) importFail('PRODUCT_IMPORT_PATCH_INVALID', `Envía máximo ${MAX_PATCHES_PER_CALL} filas por llamada`)
    const byId = new Map(patches.map(patch => [String(patch.id), patch]))

    if (byId.size !== patches.length) importFail('PRODUCT_IMPORT_PATCH_INVALID', 'Hay filas repetidas en los cambios')
    const job = await this.draft(jobId)
    const ids = [...byId.keys()]
    const found = await this.store.rowsAfter(job.id, 0, ids.length, { ids })

    if (found.length !== ids.length) importFail('PRODUCT_IMPORT_ROW_NOT_FOUND', 'Alguna de las filas no existe en esta importación')
    let identity = false

    await this.evaluate(job, actor, job.moneyConvention, { ids }, null, DRAFT, record => {
      const patch = byId.get(record.id)

      if (patch && applyPatch(record, patch)) identity = true
    })
    // Cambió un código: los repetidos del archivo dependen de todas las filas.
    if (identity) await this.evaluate(job, actor, job.moneyConvention, {}, null, DRAFT)

    return await this.refresh(job.id)
  }

  async bulkUpdate (jobId: string, patch: BulkPatch, actor: ImportActor): Promise<ImportJobRecord> {
    const job = await this.draft(jobId)
    const { filter, useSuggestedMatch, ...changes } = patch

    // Se valida una vez contra una fila vacía: un patch inválido no deja cambios a medias.
    applyPatch({ raw: sanitizeRaw({}), decisions: {} }, changes)
    let identity = false

    await this.evaluate(job, actor, job.moneyConvention, filter ?? {}, null, DRAFT, record => {
      if (applyPatch(record, changes)) identity = true
      const { kind, state, matches } = record.evaluation

      // Solo con un único candidato: si hay varios, el usuario elige fila por fila.
      if (useSuggestedMatch === true && kind === 'AMBIGUOUS' && state === 'NEEDS_DECISION' && matches.length === 1) {
        record.decisions = { ...record.decisions, action: 'UPDATE', matchProductId: matches[0].productId }
      }
    })
    if (identity) await this.evaluate(job, actor, job.moneyConvention, {}, null, DRAFT)

    return await this.refresh(job.id)
  }

  async setDocuments (jobId: string, documents: readonly ImportDocument[], actor: ImportActor): Promise<ImportJobRecord> {
    const job = await this.draft(jobId)

    if (!Array.isArray(documents) || documents.length > MAX_DOCUMENTS) importFail('PRODUCT_IMPORT_DOCUMENT_INVALID', `Máximo ${MAX_DOCUMENTS} facturas por importación`)
    const suppliers = buildSupplierIndex(await this.catalog.suppliers())
    const keys = new Set<string>()
    const clean = documents.map(input => {
      const document: ImportDocument = {
        key: String(input.key ?? '').trim(), supplierId: String(input.supplierId ?? '').trim(), docKind: String(input.docKind ?? '').trim(),
        docPrefix: String(input.docPrefix ?? '').trim() || null, docNumber: String(input.docNumber ?? '').trim(),
        issueDate: String(input.issueDate ?? '').trim(), dueDate: String(input.dueDate ?? '').trim() || null
      }
      const fail = (message: string): never => importFail('PRODUCT_IMPORT_DOCUMENT_INVALID', `Factura «${document.key || document.docNumber}»: ${message}`)

      if (document.key === '' || document.key.length > DOCUMENT_KEY_MAX || keys.has(document.key)) fail('la clave falta, es muy larga o está repetida')
      keys.add(document.key)
      if (!suppliers.byId.get(document.supplierId)?.active) fail('el proveedor no existe o está archivado')
      if (!(SUPPLIER_DOC_KINDS as readonly string[]).includes(document.docKind)) fail('el tipo de documento no es válido')
      if (document.docNumber === '' || document.docNumber.length > 40 || (document.docPrefix ?? '').length > 10) fail('el número o el prefijo no son válidos')
      if (!validDate(document.issueDate)) fail('la fecha de la factura no es válida')
      if (document.dueDate !== null && (!validDate(document.dueDate) || document.dueDate < document.issueDate)) fail('la fecha de vencimiento no es válida')

      return document
    })
    const saved = await this.store.updateJob(job.id, { documents: clean }, DRAFT)

    await this.evaluate(saved, actor, saved.moneyConvention, { stockMode: 'PURCHASE' }, null, DRAFT)

    return await this.refresh(job.id)
  }

  /**
   * Confirma el borrador: revalida TODO contra el estado actual del catálogo, exige los permisos de lo que el trabajo
   * va a hacer y lo deja en cola. Idempotente: un trabajo ya confirmado se devuelve tal cual, sin encolar otra vez.
   */
  async confirm (jobId: string, onlyValid: boolean, actor: ImportActor, capabilities: ImportCapabilities): Promise<ImportJobRecord> {
    const store = this.processingStore()
    const current = await this.get(jobId)

    if (current.confirmedAt !== null && current.status !== 'PENDING' && current.status !== 'VALIDATING') return current
    const job = await this.store.claimValidation(jobId)
    let fresh: { convention: DecimalConvention, summary: ImportSummary } | null = null
    let queued = false

    try {
      fresh = await this.revalidate(job, { ...actor, canManageTax: capabilities.manageTax })
      const blocked = fresh.summary.errorRows
      const undecided = fresh.summary.decisionRows

      if (blocked + undecided > 0 && !onlyValid) {
        importFail('PRODUCT_IMPORT_HAS_PENDING', `Quedan ${blocked} filas con errores y ${undecided} por decidir. Resuélvelas o confirma solo las filas válidas.`)
      }
      await this.authorize(job, capabilities, { state: 'READY' })
      const context: ImportJobContext = { actorId: actor.id, actorName: actor.name ?? await this.catalog.userName(actor.id), capabilities }

      await store.queue(job.id, { context, moneyConvention: fresh.convention, skipPending: onlyValid })
      queued = true
      const result = await this.store.updateJob(job.id, { summary: await this.summary(job.id), validatedAt: this.now() }, ['QUEUED', 'PROCESSING', ...TERMINAL_STATUSES])

      this.queue?.enqueue(job.id)

      return result
    } catch (caught) {
      if (!queued) {
        const patch = fresh ? { status: 'PENDING' as const, moneyConvention: fresh.convention, summary: fresh.summary, validatedAt: this.now() } : { status: 'PENDING' as const }

        await this.store.updateJob(job.id, patch, ['VALIDATING']).catch(() => undefined)
      }
      throw caught
    }
  }

  /** Detiene lo que aún no se procesó; lo ya hecho no se revierte. */
  async cancel (jobId: string): Promise<ImportJobRecord> {
    const store = this.processingStore()

    await this.get(jobId)
    const cancelled = await store.cancel(jobId)

    // El reporte dice qué alcanzó a hacerse; si un procesador sigue con su unidad en curso, lo actualiza al detenerse.
    return await store.finish(jobId, { status: 'CANCELLED', report: buildImportReport(cancelled, await this.allRows(jobId), this.now()), error: null })
  }

  /**
   * Reintenta solo las filas fallidas de un trabajo terminado. Las de producto nuevo que ya lo crearon retoman donde
   * quedaron; las demás se revalidan contra el catálogo actual (existencias, precios, códigos) CONSERVANDO lo confirmado (acción y producto): si ahora el
   * código pertenece a otro producto, la fila sigue fallida con ese motivo en vez de convertirse en otra cosa.
   */
  async retry (jobId: string, actor: ImportActor, capabilities: ImportCapabilities): Promise<ImportJobRecord> {
    const store = this.processingStore()
    const current = await this.get(jobId)

    if (current.status !== 'COMPLETED_WITH_ERRORS' && current.status !== 'FAILED') importFail('PRODUCT_IMPORT_NOT_RETRYABLE', 'Solo se reintentan importaciones terminadas con filas fallidas')
    const job = await store.reopen(jobId)
    let requeued = false

    try {
      // Permisos sobre lo que las filas fallidas iban a hacer, antes de tocarlas.
      await this.authorize(job, capabilities, { state: 'FAILED' }, ['PRODUCT_IMPORT_NOTHING_TO_RETRY', 'La importación no tiene filas fallidas para reintentar.'])
      await this.evaluate(job, { ...actor, canManageTax: capabilities.manageTax }, job.moneyConvention, { state: 'FAILED', withoutProduct: true }, null, ['VALIDATING'], record => {
        // Se fija lo confirmado la primera vez; un reintento posterior no lo reemplaza por el resultado de una revalidación fallida.
        const action = record.decisions.action ?? record.evaluation.action
        const matchProductId = record.decisions.matchProductId ?? (action === 'UPDATE' ? record.evaluation.matchProductId : null)

        record.decisions = { ...record.decisions, action, ...(matchProductId ? { matchProductId } : {}) }
      })
      const stillFailing: Array<{ id: string, error: string }> = []

      for (const state of ['BLOCKED', 'NEEDS_DECISION'] as const) {
        for (let after = 0; ;) {
          const page = await this.store.rowsAfter(job.id, after, CHUNK, { state })

          for (const row of page) stillFailing.push({ id: row.id, error: row.evaluation.issues.find(issue => issue.level === 'ERROR')?.message ?? row.evaluation.issues[0]?.message ?? 'La fila necesita una decisión: corrígela en el archivo y vuelve a importarla.' })
          if (page.length < CHUNK) break
          after = page[page.length - 1].rowNumber
        }
      }
      const context: ImportJobContext = { actorId: actor.id, actorName: actor.name ?? await this.catalog.userName(actor.id), capabilities }
      const { job: result, ready } = await store.requeue(job.id, { context, stillFailing, restore: current.status })

      requeued = true
      if (ready === 0) importFail('PRODUCT_IMPORT_NOTHING_TO_RETRY', 'Las filas fallidas siguen sin poder procesarse. Revisa el motivo de cada una.')
      this.queue?.enqueue(job.id)

      return result
    } catch (caught) {
      // Nada queda a medias: las filas que se alcanzaron a revalidar vuelven a FAILED y el trabajo a su estado.
      if (!requeued) await store.abortRetry(job.id, current.status).catch(() => undefined)
      throw caught
    }
  }

  /** Todas las filas del trabajo, por páginas (reportes y archivos). */
  async allRows (jobId: string, selection: RowSelection = {}): Promise<ImportRowRecord[]> {
    await this.get(jobId)
    const rows: ImportRowRecord[] = []

    for (let after = 0; ;) {
      const page = await this.store.rowsAfter(jobId, after, CHUNK, selection)

      rows.push(...page)
      if (page.length < CHUNK) return rows
      after = page[page.length - 1].rowNumber
    }
  }

  /**
   * Permisos efectivos según lo que las filas van a hacer, y reglas de las compras: una factura = una compra con
   * todas sus líneas (no se parte) y un producto no se repite dentro de la misma factura.
   */
  private async authorize (job: ImportJobRecord, capabilities: ImportCapabilities, selection: RowSelection, empty: readonly [string, string] = ['PRODUCT_IMPORT_NOTHING_TO_PROCESS', 'No hay filas listas para procesar.']): Promise<void> {
    const needs = new Set<ImportCapability>()
    const documents = new Map<string, Set<string>>()
    let rows = 0

    for (let after = 0; ;) {
      const page = await this.store.rowsAfter(job.id, after, CHUNK, selection)

      for (const row of page) {
        rows += 1
        for (const need of requiredCapabilities(row.row, row.evaluation)) needs.add(need)
        if (row.evaluation.stockMode !== 'PURCHASE' || row.evaluation.documentKey === null) continue
        const units = documents.get(row.evaluation.documentKey) ?? new Set<string>()
        const unit = row.productId ?? row.evaluation.matchProductId ?? row.id

        if (units.has(unit)) importFail('PRODUCT_IMPORT_DOCUMENT_INVALID', `La factura «${row.evaluation.documentKey}» trae dos filas del mismo producto (fila ${row.rowNumber}). Deja una sola.`)
        units.add(unit)
        documents.set(row.evaluation.documentKey, units)
        if (units.size > MAX_LINES) importFail('PRODUCT_IMPORT_DOCUMENT_TOO_LARGE', `La factura «${row.evaluation.documentKey}» tiene más de ${MAX_LINES} filas y una factura se registra completa. Divídela en varios documentos.`)
      }
      if (page.length < CHUNK) break
      after = page[page.length - 1].rowNumber
    }
    if (rows === 0) importFail(empty[0], empty[1])
    const missing = [...needs].filter(need => !capabilities[need])

    if (missing.length > 0) importFail('PRODUCT_IMPORT_FORBIDDEN', `No tienes permiso para ${missing.map(need => CAPABILITY_LABELS[need]).join(', ')}. La importación no se confirmó.`)
    if (documents.size > 0) await this.checkPurchases(job, selection, [...documents.keys()])
  }

  /**
   * D-01: antes de cualquier efecto, cada factura (a) está completa: ninguna de sus filas quedó con error o sin
   * decidir, ni siquiera con «solo filas válidas»; y (b) pasa la vista previa tributaria del registro manual (impuesto
   * declarado, tolerancia, proveedor responsable, destinación). Las líneas se arman con `purchaseLineOf`, la misma
   * función que usa el procesador.
   */
  private async checkPurchases (job: ImportJobRecord, selection: RowSelection, documentKeys: readonly string[]): Promise<void> {
    const wanted = new Set(documentKeys)
    const ready = new Map<string, ImportRowRecord[]>()

    for (let after = 0; ;) {
      const page = await this.store.rowsAfter(job.id, after, CHUNK, selection)

      for (const row of page) {
        const key = row.evaluation.documentKey

        if (row.evaluation.stockMode === 'PURCHASE' && key !== null && wanted.has(key)) ready.set(key, [...(ready.get(key) ?? []), row])
      }
      if (page.length < CHUNK) break
      after = page[page.length - 1].rowNumber
    }
    if (selection.state === 'READY') {
      for (const state of ['BLOCKED', 'NEEDS_DECISION'] as const) {
        for (let after = 0; ;) {
          const page = await this.store.rowsAfter(job.id, after, CHUNK, { state })
          const open = page.find(row => {
            const key = row.evaluation.documentKey ?? row.decisions.documentKey ?? null

            return key !== null && wanted.has(key)
          })

          if (open) importFail('PRODUCT_IMPORT_DOCUMENT_INCOMPLETE', `La factura «${open.evaluation.documentKey ?? open.decisions.documentKey}» tiene filas sin resolver (fila ${open.rowNumber}). Una factura se registra completa: resuélvelas antes de confirmar.`)
          if (page.length < CHUNK) break
          after = page[page.length - 1].rowNumber
        }
      }
    }
    const documents = new Map(job.documents.map(document => [document.key, document]))
    const problems: string[] = []

    for (const [key, rows] of ready) {
      if (!documents.has(key)) { problems.push(`faltan los datos de la factura «${key}»`); continue }
      const { issues: found } = await this.purchaseCheck(documents, rows)

      for (const row of rows) {
        const issue = found.get(row.id)

        if (issue) problems.push(`fila ${row.rowNumber}: ${issue.message}`)
      }
    }
    if (problems.length > 0) {
      importFail('PRODUCT_IMPORT_PURCHASE_TAX_INVALID', `No se registró ninguna compra. Revisa el impuesto de compra: ${problems.slice(0, 10).join('; ')}${problems.length > 10 ? ` y ${problems.length - 10} más` : ''}.`)
    }
  }

  private async revalidate (job: ImportJobRecord, actor: ImportActor): Promise<{ convention: DecimalConvention, summary: ImportSummary }> {
    const projection = await this.store.codeProjection(job.id)
    const convention = detectDecimalConvention(projection.flatMap(row => [row.salePrice, row.unitCost]))

    await this.evaluate(job, actor, convention, {}, buildCodeIndex(projection), ['VALIDATING'])

    return { convention, summary: await this.summary(job.id) }
  }

  async discard (jobId: string): Promise<ImportJobRecord> {
    await this.get(jobId)

    return await this.store.discard(jobId)
  }

  async setTargetMargin (percent: string | null | undefined, actor: ImportActor): Promise<void> {
    const text = String(percent ?? '').trim()

    if (text === '') { await this.settings.setTargetMargin(null, actor.id)

 return }
    const basisPoints = parsePercentToBasisPoints(text)

    if (basisPoints === null) importFail('PRODUCT_IMPORT_MARGIN_INVALID', 'El margen objetivo debe estar entre 0 y 100, con máximo dos decimales')
    else await this.settings.setTargetMargin(formatBasisPoints(basisPoints), actor.id)
  }

  /** Nombres vigentes del comercio para la plantilla (sin identificadores). */
  async templateData (): Promise<ImportTemplateData> {
    const [categories, suppliers] = await Promise.all([this.catalog.categories(), this.catalog.suppliers()])
    const sorted = (names: string[]): string[] => [...new Set(names)].sort((a, b) => a.localeCompare(b, 'es'))

    return { categories: sorted(categories.map(category => category.name)), suppliers: sorted(suppliers.filter(supplier => supplier.active).map(supplier => supplier.name)) }
  }

  /** Nombre del proveedor de cada factura, para mostrarla. */
  async supplierNames (job: ImportJobRecord): Promise<Map<string, string>> {
    if (job.documents.length === 0) return new Map()

    return new Map((await this.catalog.suppliers()).map(supplier => [supplier.id, supplier.name]))
  }

  private async draft (jobId: string): Promise<ImportJobRecord> {
    const job = await this.get(jobId)

    if (job.status === 'VALIDATING') importFail('PRODUCT_IMPORT_BUSY', 'La importación se está validando. Espera un momento e inténtalo de nuevo.')
    if (job.status !== 'PENDING') importFail('PRODUCT_IMPORT_NOT_EDITABLE', 'Esta importación ya no se puede modificar')

    return job
  }

  private async summary (jobId: string): Promise<ImportSummary> {
    const [facts, target] = await Promise.all([this.store.summaryFacts(jobId), this.settings.targetMarginBps()])

    return summarizeImport(facts, target)
  }

  private async refresh (jobId: string): Promise<ImportJobRecord> {
    return await this.store.updateJob(jobId, { summary: await this.summary(jobId) }, DRAFT)
  }

  /**
   * Reglas tributarias de la factura manual (vista previa de compras) sobre filas de compra con su factura. La usan la
   * validación del borrador, para avisar en el paso donde se corrige, y la confirmación, como última barrera.
   */
  private async purchaseCheck (
    documents: ReadonlyMap<string, ImportDocument>, rows: ReadonlyArray<Pick<ImportRowRecord, 'id' | 'row' | 'decisions' | 'evaluation'>>
  ): Promise<{ issues: Map<string, { code: string, message: string }>, costs: Map<string, bigint> }> {
    const found = new Map<string, { code: string, message: string }>()
    /** Costo con que cada línea entra al inventario: base + IVA no recuperable. Solo líneas que el registro aceptaría. */
    const costs = new Map<string, bigint>()
    const lines = new Map<string, PurchaseTaxPreviewInput['lines']>()

    for (const { id, row, decisions, evaluation } of rows) {
      const document = documents.get(evaluation.documentKey ?? '')

      if (!document) continue
      try {
        const line = { key: id, qty: evaluation.unitsIn, ...purchaseLineOf(row, decisions, evaluation.unitsIn, document.issueDate) }

        lines.set(document.key, [...(lines.get(document.key) ?? []), line])
      } catch (caught) {
        found.set(id, { code: 'PURCHASE_TAX_INVALID', message: caught instanceof Error ? caught.message : 'línea inválida' })
      }
    }
    for (const [key, sent] of lines) {
      const document = documents.get(key) as ImportDocument
      const destinations = new Map(sent.map(line => [line.key, line.destination]))
      const checked: PurchaseTaxPreviewResult['lines'] = []

      // La regla es por línea: se consulta por tandas del máximo de una factura (el exceso lo rechaza `authorize`).
      for (let start = 0; start < sent.length; start += MAX_LINES) {
        const preview = await this.catalog.purchaseTaxPreview({ thirdPartyId: document.supplierId, docKind: document.docKind, issueDate: document.issueDate, lines: sent.slice(start, start + MAX_LINES) })

        checked.push(...preview.lines)
      }
      for (const line of checked) {
        if (line.issue !== null) found.set(line.key, { code: 'PURCHASE_TAX_INVALID', message: PURCHASE_ISSUE_TEXT[line.issue] ?? line.issue })
        else if (line.destinationRequired && (destinations.get(line.key) ?? null) === null) {
          found.set(line.key, { code: 'PURCHASE_DESTINATION_REQUIRED', message: 'indica si este producto lo vendes con IVA, exento o excluido; de eso depende si descuentas el IVA de la compra' })
        } else costs.set(line.key, minor(line.base, 'base') + minor(line.nonRecoverable, 'nonRecoverable'))
      }
    }

    return { issues: found, costs }
  }

  private async references (): Promise<References> {
    const [categories, suppliers, taxProfile, targetMarginBps] = await Promise.all([
      this.catalog.categories(), this.catalog.suppliers(), this.catalog.taxProfile(), this.settings.targetMarginBps()
    ])

    return { categories: buildCategoryIndex(categories), suppliers: buildSupplierIndex(suppliers), taxProfile, targetMarginBps }
  }

  /**
   * Evalúa las filas seleccionadas por lotes de 500 en orden de fila. Por lote: una lectura de filas, las del
   * catálogo por conjuntos (productos, vínculos de proveedor, capas de costo) y una escritura. Las referencias
   * del comercio (categorías, proveedores, perfil fiscal, margen) se cargan una sola vez.
   */
  private async evaluate (
    job: ImportJobRecord, actor: ImportActor, convention: DecimalConvention, selection: RowSelection, codes: CodeIndex | null,
    expected: readonly JobStatus[], mutate?: (record: ImportRowRecord) => void
  ): Promise<void> {
    const references = await this.references()
    const codeIndex = codes ?? buildCodeIndex(await this.store.codeProjection(job.id))
    const documents = new Map(job.documents.map(document => [document.key, document]))
    const at = this.now()
    let after = 0
    let attempts = 0

    for (;;) {
      const records = await this.store.rowsAfter(job.id, after, CHUNK, selection)

      if (records.length === 0) break
      const read = new Map(records.map(record => [record.id, rowFingerprint(record)]))
      const prepared = records.map(record => {
        mutate?.(record)

        return { record, ...normalizeRow(record.raw, convention) }
      })
      const { products, links } = await this.catalog.lookup({
        barcodes: unique(prepared.map(item => item.row.barcode)),
        skus: unique(prepared.map(item => item.row.sku)),
        nameKeys: unique(prepared.map(item => foldName(item.row.name))),
        productIds: unique(prepared.map(item => item.record.decisions.matchProductId)),
        supplierSkus: unique(prepared.map(item => foldName(item.row.supplierSku)))
      })
      const context: EvaluationContext = {
        canManageTax: actor.canManageTax, at, taxProfile: references.taxProfile, targetMarginBps: references.targetMarginBps,
        catalog: buildCatalogIndex(products, links), categories: references.categories, suppliers: references.suppliers,
        documents, layers: await this.catalog.layers(products.map(product => product.id)), codes: codeIndex
      }
      const evaluated = prepared.map(({ record, row, issues }) => ({
        ...record,
        row,
        evaluation: evaluateRow({ rowNumber: record.rowNumber, row, formatIssues: issues, decisions: record.decisions }, context),
        validatedHash: hashOf(row, record.decisions)
      }))
      // Lo que ya falta (costo, impuesto, factura) tiene su propia incidencia; aquí solo se revisan compras con sus datos.
      const purchases = evaluated.filter(({ row, evaluation }) => evaluation.stockMode === 'PURCHASE' && row.unitCost !== null && row.purchaseTaxCode !== null)
      const { issues: taxIssues, costs } = await this.purchaseCheck(documents, purchases)
      const formatIssues = new Map(prepared.map(({ record, issues }) => [record.id, issues]))

      for (const record of purchases) {
        const issue = taxIssues.get(record.id)
        const purchaseCostMinor = costs.get(record.id)

        // Con la factura conocida, inversión y ganancia usan el costo real que entrará al inventario.
        if (purchaseCostMinor !== undefined) {
          record.evaluation = evaluateRow({ rowNumber: record.rowNumber, row: record.row, formatIssues: formatIssues.get(record.id) ?? [], decisions: record.decisions, purchaseCostMinor }, context)
        }
        if (!issue) continue
        const { evaluation } = record
        const message = `${issue.message.charAt(0).toUpperCase()}${issue.message.slice(1)}${/[.]$/.test(issue.message) ? '' : '.'}`

        record.evaluation = { ...evaluation, state: evaluation.state === 'BLOCKED' ? 'BLOCKED' : 'NEEDS_DECISION', issues: [...evaluation.issues, warning(issue.code, 'purchaseTaxCode', message)] }
      }
      if (!await this.store.saveRows(job.id, evaluated, expected, read)) {
        // Otra persona guardó estas filas mientras se evaluaban: se releen y el cambio se aplica sobre lo que ella dejó.
        if (++attempts >= MAX_ROW_ATTEMPTS) importFail('PRODUCT_IMPORT_ROWS_CHANGED', 'Otra persona está cambiando estos productos ahora mismo. Espera un momento y vuelve a intentarlo.')
        continue
      }
      attempts = 0
      after = records[records.length - 1].rowNumber
      if (records.length < CHUNK) break
    }
  }
}

export type { ImportAction, QuantityMode }
