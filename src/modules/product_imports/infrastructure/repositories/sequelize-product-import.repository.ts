import { randomUUID } from 'node:crypto'

import { col, fn, Op, type Transaction, UniqueConstraintError, where as sqlWhere, type WhereOptions } from 'sequelize'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import type { ImportReport } from '../../application/import-report'
import type { ProcessingStore, RowMark } from '../../application/product-import.processor'
import {
type ImportJobRecord, type ImportJobStore, type ImportRowRecord, type NewImportRow, type RowFilter, rowFingerprint, type RowSelection, unvalidated
} from '../../application/product-import.service'
import { EXISTING_PRICE_DECISION, EXISTING_STOCK_DECISION } from '../../domain/evaluate-row'
import type { DecimalConvention } from '../../domain/money'
import {
  foldName, type ImportDocument, importFail, type ImportJobContext, type JobStatus, MAX_ROWS_PER_JOB, type RawRow, type RowDecisions, type RowEvaluation, type RowResult
} from '../../domain/product-import'
import type { ImportSummary, SummaryFacts } from '../../domain/profitability'
import { ensureProductImportColumns } from '../db/sequelize/product-imports-schema'

type Row = Record<string, unknown>

const JOB_ATTRIBUTES = ['id', 'status', 'fileName', 'idempotencyKey', 'totalRows', 'processedRows', 'failedRows', 'moneyConvention', 'summary', 'documents', 'report', 'error', 'createdBy', 'createdByName', 'validatedAt', 'context', 'startedAt', 'confirmedAt', 'finishedAt', 'createdAt', 'updatedAt']
const ROW_ATTRIBUTES = [
  'id', 'jobId', 'rowNumber', 'operationKey', 'raw', 'name', 'barcode', 'sku', 'category', 'salePrice', 'unitCost', 'quantity', 'supplier', 'supplierSku', 'taxCode', 'purchaseTaxCode', 'costIncludesTax',
  'decisions', 'kind', 'state', 'action', 'stockMode', 'quantityMode', 'updateFields', 'matchProductId', 'categoryId', 'createCategory', 'supplierId', 'linkSupplier',
  'documentKey', 'adjustReason', 'currentStock', 'resultingStock', 'unitsIn', 'issues', 'matches', 'profit', 'unresolvedCategory', 'unresolvedSupplier',
  'validatedHash', 'productId', 'result', 'error', 'createdAt'
]
/** Columnas que reescribe una validación; `id`, `jobId`, `rowNumber`, `operationKey` y `createdAt` no cambian. */
const SAVED_COLUMNS = [
  'raw', 'name', 'nameKey', 'barcode', 'sku', 'category', 'categoryKey', 'salePrice', 'unitCost', 'quantity', 'supplier', 'supplierKey', 'supplierSku', 'taxCode', 'purchaseTaxCode', 'costIncludesTax',
  'decisions', 'kind', 'state', 'action', 'stockMode', 'quantityMode', 'updateFields', 'matchProductId', 'categoryId', 'createCategory', 'supplierId', 'linkSupplier',
  'documentKey', 'adjustReason', 'currentStock', 'resultingStock', 'unitsIn', 'issues', 'errorCount', 'warningCount', 'matches', 'profit', 'profitStatus',
  'unresolvedCategory', 'unresolvedSupplier', 'validatedHash', 'updatedAt'
]
/** Una validación que no avanza en este tiempo se considera abandonada (proceso caído) y se puede retomar. */
const STALE_VALIDATION_MS = 2 * 60_000
const json = <T>(value: unknown, fallback: T): T => {
  if (typeof value !== 'string' || value === '') return fallback
  try { return JSON.parse(value) as T } catch { return fallback }
}
const date = (value: unknown): Date | null => (value === null || value === undefined ? null : value instanceof Date ? value : new Date(String(value)))
const text = (value: unknown): string | null => (value === null || value === undefined ? null : String(value))
const int = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value))
const bool = (value: unknown): boolean => value === true || value === 1 || value === '1'
const nullableBool = (value: unknown): boolean | null => (value === null || value === undefined ? null : bool(value))
const toJob = (row: Row): ImportJobRecord => ({
  id: String(row.id),
  status: String(row.status) as JobStatus,
  fileName: String(row.fileName),
  idempotencyKey: String(row.idempotencyKey),
  totalRows: Number(row.totalRows),
  processedRows: Number(row.processedRows),
  failedRows: Number(row.failedRows),
  moneyConvention: (text(row.moneyConvention) as DecimalConvention),
  summary: json<ImportSummary | null>(row.summary, null),
  documents: json<ImportDocument[]>(row.documents, []),
  report: json<ImportReport | null>(row.report, null),
  error: text(row.error),
  createdBy: String(row.createdBy),
  createdByName: text(row.createdByName),
  validatedAt: date(row.validatedAt),
  context: json<ImportJobContext | null>(row.context, null),
  startedAt: date(row.startedAt),
  confirmedAt: date(row.confirmedAt),
  finishedAt: date(row.finishedAt),
  createdAt: date(row.createdAt) ?? new Date(0),
  updatedAt: date(row.updatedAt) ?? new Date(0)
})
const EMPTY_RAW: RawRow = { name: null, barcode: null, sku: null, category: null, salePrice: null, unitCost: null, quantity: null, supplier: null, supplierSku: null, taxCode: null, purchaseTaxCode: null, costIncludesTax: null, supplyType: null }
const toRecord = (row: Row): ImportRowRecord => ({
  id: String(row.id),
  jobId: String(row.jobId),
  rowNumber: Number(row.rowNumber),
  operationKey: String(row.operationKey),
  // Filas guardadas antes de D-01 no traen las celdas de compra: se completan con null.
  raw: { ...EMPTY_RAW, ...json<Partial<RawRow>>(row.raw, {}) },
  row: {
    name: text(row.name), barcode: text(row.barcode), sku: text(row.sku), category: text(row.category), salePrice: text(row.salePrice),
    unitCost: text(row.unitCost), quantity: int(row.quantity), supplier: text(row.supplier), supplierSku: text(row.supplierSku), taxCode: text(row.taxCode),
    purchaseTaxCode: text(row.purchaseTaxCode), costIncludesTax: nullableBool(row.costIncludesTax)
  },
  decisions: json<RowDecisions>(row.decisions, {}),
  evaluation: {
    kind: String(row.kind) as RowEvaluation['kind'],
    state: String(row.state) as RowEvaluation['state'],
    action: String(row.action) as RowEvaluation['action'],
    stockMode: String(row.stockMode) as RowEvaluation['stockMode'],
    quantityMode: String(row.quantityMode) as RowEvaluation['quantityMode'],
    updateFields: json<RowEvaluation['updateFields']>(row.updateFields, []),
    matchProductId: text(row.matchProductId),
    matches: json<RowEvaluation['matches']>(row.matches, []),
    categoryId: text(row.categoryId),
    createCategory: bool(row.createCategory),
    supplierId: text(row.supplierId),
    linkSupplier: bool(row.linkSupplier),
    documentKey: text(row.documentKey),
    adjustReason: text(row.adjustReason),
    currentStock: int(row.currentStock),
    resultingStock: int(row.resultingStock),
    unitsIn: Number(row.unitsIn ?? 0),
    issues: json<RowEvaluation['issues']>(row.issues, []),
    profit: json<RowEvaluation['profit']>(row.profit, null),
    unresolvedCategory: text(row.unresolvedCategory),
    unresolvedSupplier: text(row.unresolvedSupplier)
  },
  validatedHash: text(row.validatedHash),
  productId: text(row.productId),
  result: json<RowResult | null>(row.result, null),
  error: text(row.error)
})

/** Borrador de importación por comercio: tablas del esquema del tenant, siempre acotadas por `idStore`. */
export class SequelizeProductImportRepository implements ImportJobStore, ProcessingStore {
  private static readonly prepared = new Map<string, Promise<void>>()

  private readonly unit: SequelizeCashRepository

  private readonly tenant: string

  constructor (private readonly storeId: string) {
    this.unit = new SequelizeCashRepository(storeId)
    this.tenant = getTenantName(storeId)
  }

  private get jobs () { return models.ProductImportJob.schema(this.tenant) }

  private get rows () { return models.ProductImportRow.schema(this.tenant) }

  /** Columnas de procesamiento en tenants que crearon las tablas antes de existir (una comprobación por proceso). */
  private async ready (): Promise<void> {
    const known = SequelizeProductImportRepository.prepared
    let pending = known.get(this.tenant)

    if (!pending) {
      pending = ensureProductImportColumns(connect().getQueryInterface(), this.tenant).catch(error => { known.delete(this.tenant); throw error })
      known.set(this.tenant, pending)
    }
    await pending
  }

  private async find (where: WhereOptions, transaction?: Transaction): Promise<ImportJobRecord | null> {
    const row = await this.jobs.findOne({ attributes: JOB_ATTRIBUTES, where: { ...where, idStore: this.storeId }, raw: true, transaction }) as unknown as Row | null

    return row ? toJob(row) : null
  }

  private async required (jobId: string, transaction: Transaction, expected: readonly JobStatus[]): Promise<ImportJobRecord> {
    const job = await this.find({ id: jobId }, transaction) ?? importFail('PRODUCT_IMPORT_NOT_FOUND', 'La importación no existe')

    if (!expected.includes(job.status)) {
      if (job.status === 'VALIDATING') importFail('PRODUCT_IMPORT_BUSY', 'La importación se está validando. Espera un momento e inténtalo de nuevo.')
      importFail('PRODUCT_IMPORT_NOT_EDITABLE', 'Esta importación ya no se puede modificar')
    }

    return job
  }

  async getJob (id: string): Promise<ImportJobRecord | null> {
    await this.ready()

    return await this.find({ id })
  }

  async createJob (input: { idempotencyKey: string, fileName: string, actorId: string, actorName: string | null }): Promise<ImportJobRecord> {
    const byKey = { idempotencyKey: input.idempotencyKey }

    await this.ready()
    try {
      return await this.unit.transaction(async (_port, transaction) => {
        const existing = await this.find(byKey, transaction)

        if (existing) return existing
        const now = new Date()
        const id = randomUUID()

        await this.jobs.create({
          id, idStore: this.storeId, status: 'PENDING', fileName: input.fileName, idempotencyKey: input.idempotencyKey, totalRows: 0, processedRows: 0, failedRows: 0,
          documents: '[]', createdBy: input.actorId, createdByName: input.actorName, createdAt: now, updatedAt: now
        }, { transaction })

        return await this.find({ id }, transaction) ?? importFail('PRODUCT_IMPORT_NOT_FOUND', 'La importación no existe')
      })
    } catch (caught) {
      // Dos peticiones con la misma clave a la vez: la segunda devuelve el trabajo de la primera.
      const existing = caught instanceof UniqueConstraintError ? await this.find(byKey) : null

      if (existing) return existing
      throw caught
    }
  }

  async listJobs (limit: number, offset: number): Promise<{ items: ImportJobRecord[], total: number }> {
    const where = { idStore: this.storeId }

    await this.ready()
    const [rows, total] = await Promise.all([
      this.jobs.findAll({ attributes: JOB_ATTRIBUTES, where, order: [['createdAt', 'DESC'], ['id', 'ASC']], limit, offset, raw: true }) as unknown as Promise<Row[]>,
      this.jobs.count({ where })
    ])

    return { items: rows.map(toJob), total }
  }

  async appendRows (jobId: string, entries: readonly NewImportRow[]): Promise<ImportJobRecord> {
    return await this.unit.transaction(async (_port, transaction) => {
      await this.required(jobId, transaction, ['PENDING'])
      const now = new Date()

      await this.rows.destroy({ where: { jobId, rowNumber: { [Op.in]: entries.map(entry => entry.rowNumber) } }, transaction })
      await this.rows.bulkCreate(entries.map(entry => ({
        id: randomUUID(), jobId, idStore: this.storeId, rowNumber: entry.rowNumber, operationKey: `imp-${jobId}-${entry.rowNumber}`, createdAt: now,
        ...this.values({ raw: entry.raw, row: entry.row, decisions: {}, evaluation: unvalidated(), validatedHash: null }, now)
      })), { transaction })
      const total = await this.rows.count({ where: { jobId }, transaction })

      if (total > MAX_ROWS_PER_JOB) importFail('PRODUCT_IMPORT_TOO_MANY_ROWS', `Una importación admite máximo ${MAX_ROWS_PER_JOB.toLocaleString('es-CO')} filas. Divide el archivo.`)
      // Filas nuevas: el resumen anterior ya no describe el trabajo.
      await this.jobs.update({ totalRows: total, summary: null, validatedAt: null, updatedAt: now }, { where: { id: jobId, idStore: this.storeId }, transaction })

      return await this.required(jobId, transaction, ['PENDING'])
    })
  }

  async claimValidation (jobId: string): Promise<ImportJobRecord> {
    return await this.unit.transaction(async (_port, transaction) => {
      const job = await this.required(jobId, transaction, ['PENDING', 'VALIDATING'])

      if (job.status === 'VALIDATING' && Date.now() - job.updatedAt.getTime() < STALE_VALIDATION_MS) importFail('PRODUCT_IMPORT_BUSY', 'La importación ya se está validando. Espera un momento.')
      await this.jobs.update({ status: 'VALIDATING', updatedAt: new Date() }, { where: { id: jobId, idStore: this.storeId }, transaction })

      return { ...job, status: 'VALIDATING' }
    })
  }

  async updateJob (jobId: string, patch: Partial<Pick<ImportJobRecord, 'status' | 'summary' | 'documents' | 'moneyConvention' | 'validatedAt' | 'finishedAt'>>, expected: readonly JobStatus[]): Promise<ImportJobRecord> {
    return await this.unit.transaction(async (_port, transaction) => {
      await this.required(jobId, transaction, expected)
      const values: Row = { updatedAt: new Date() }

      if (patch.status !== undefined) values.status = patch.status
      if (patch.summary !== undefined) values.summary = patch.summary === null ? null : JSON.stringify(patch.summary)
      if (patch.documents !== undefined) values.documents = JSON.stringify(patch.documents)
      if (patch.moneyConvention !== undefined) values.moneyConvention = patch.moneyConvention
      if (patch.validatedAt !== undefined) values.validatedAt = patch.validatedAt
      if (patch.finishedAt !== undefined) values.finishedAt = patch.finishedAt
      await this.jobs.update(values, { where: { id: jobId, idStore: this.storeId }, transaction })

      return await this.find({ id: jobId }, transaction) ?? importFail('PRODUCT_IMPORT_NOT_FOUND', 'La importación no existe')
    })
  }

  async discard (jobId: string): Promise<ImportJobRecord> {
    return await this.unit.transaction(async (_port, transaction) => {
      const job = await this.required(jobId, transaction, ['PENDING', 'VALIDATING'])

      if (job.status === 'VALIDATING' && Date.now() - job.updatedAt.getTime() < STALE_VALIDATION_MS) importFail('PRODUCT_IMPORT_BUSY', 'La importación se está validando. Espera un momento e inténtalo de nuevo.')
      const now = new Date()

      // El borrador descartado no deja filas; el trabajo queda en el historial como cancelado.
      await this.rows.destroy({ where: { jobId, idStore: this.storeId }, transaction })
      await this.jobs.update({ status: 'CANCELLED', summary: null, finishedAt: now, updatedAt: now }, { where: { id: jobId, idStore: this.storeId }, transaction })

      return await this.find({ id: jobId }, transaction) ?? importFail('PRODUCT_IMPORT_NOT_FOUND', 'La importación no existe')
    })
  }

  /** Confirma: VALIDATING → QUEUED con el contexto del actor; las filas sin resolver se omiten con su motivo. */
  async queue (jobId: string, input: { context: ImportJobContext, moneyConvention: DecimalConvention, skipPending: boolean }): Promise<ImportJobRecord> {
    return await this.unit.transaction(async (_port, transaction) => {
      await this.required(jobId, transaction, ['VALIDATING'])
      const now = new Date()

      if (input.skipPending) {
        const scope = { jobId, idStore: this.storeId }

        await this.rows.update({ state: 'SKIPPED', error: 'Omitida al confirmar: tenía errores sin corregir.', updatedAt: now }, { where: { ...scope, state: 'BLOCKED' }, transaction })
        await this.rows.update({ state: 'SKIPPED', error: 'Omitida al confirmar: faltaba una decisión.', updatedAt: now }, { where: { ...scope, state: 'NEEDS_DECISION' }, transaction })
      }
      await this.jobs.update({
        status: 'QUEUED', context: JSON.stringify(input.context), moneyConvention: input.moneyConvention, confirmedAt: now, startedAt: null, finishedAt: null,
        processedRows: 0, failedRows: 0, report: null, error: null, updatedAt: now
      }, { where: { id: jobId, idStore: this.storeId }, transaction })

      return await this.required(jobId, transaction, ['QUEUED'])
    })
  }

  async cancel (jobId: string): Promise<ImportJobRecord> {
    return await this.unit.transaction(async (_port, transaction) => {
      const job = await this.find({ id: jobId }, transaction) ?? importFail('PRODUCT_IMPORT_NOT_FOUND', 'La importación no existe')

      if (job.status !== 'QUEUED' && job.status !== 'PROCESSING') importFail('PRODUCT_IMPORT_NOT_CANCELLABLE', 'Solo se cancela una importación en cola o en proceso')
      const now = new Date()

      // La unidad que esté a mitad termina y deja su estado real; lo demás ya no se procesa.
      await this.rows.update({ state: 'SKIPPED', error: 'No se procesó: la importación se canceló.', updatedAt: now }, { where: { jobId, idStore: this.storeId, state: { [Op.in]: ['READY', 'PROCESSING'] } }, transaction })
      await this.jobs.update({ status: 'CANCELLED', finishedAt: now, updatedAt: now }, { where: { id: jobId, idStore: this.storeId }, transaction })

      return await this.required(jobId, transaction, ['CANCELLED'])
    })
  }

  async reopen (jobId: string): Promise<ImportJobRecord> {
    return await this.unit.transaction(async (_port, transaction) => {
      const job = await this.find({ id: jobId }, transaction) ?? importFail('PRODUCT_IMPORT_NOT_FOUND', 'La importación no existe')
      const [changed] = await this.jobs.update({ status: 'VALIDATING', updatedAt: new Date() }, {
        where: { id: jobId, idStore: this.storeId, status: { [Op.in]: ['COMPLETED_WITH_ERRORS', 'FAILED'] } }, transaction
      })

      if (changed !== 1) importFail('PRODUCT_IMPORT_NOT_RETRYABLE', 'Solo se reintentan importaciones terminadas con filas fallidas')

      return { ...job, status: 'VALIDATING' }
    })
  }

  async requeue (jobId: string, input: { context: ImportJobContext, stillFailing: ReadonlyArray<{ id: string, error: string }>, restore: JobStatus }): Promise<{ job: ImportJobRecord, ready: number }> {
    return await this.unit.transaction(async (_port, transaction) => {
      await this.required(jobId, transaction, ['VALIDATING'])
      const now = new Date()
      const scope = { jobId, idStore: this.storeId }

      // Las fallidas cuyo producto ya creó este trabajo retoman donde quedaron; las DONE no se tocan.
      await this.rows.update({ state: 'READY', error: null, updatedAt: now }, { where: { ...scope, state: 'FAILED', action: 'CREATE', productId: { [Op.ne]: null } }, transaction })
      for (const row of input.stillFailing) await this.rows.update({ state: 'FAILED', error: row.error, updatedAt: now }, { where: { ...scope, id: row.id }, transaction })
      const ready = await this.rows.count({ where: { ...scope, state: 'READY' }, transaction })

      await this.jobs.update(ready === 0
        ? { status: input.restore, updatedAt: now }
        : { status: 'QUEUED', context: JSON.stringify(input.context), finishedAt: null, error: null, updatedAt: now }, { where: { id: jobId, idStore: this.storeId }, transaction })

      return { job: await this.find({ id: jobId }, transaction) ?? importFail('PRODUCT_IMPORT_NOT_FOUND', 'La importación no existe'), ready }
    })
  }

  async abortRetry (jobId: string, restore: JobStatus): Promise<void> {
    await this.unit.transaction(async (_port, transaction) => {
      await this.required(jobId, transaction, ['VALIDATING'])
      const now = new Date()

      await this.rows.update({ state: 'FAILED', updatedAt: now }, { where: { jobId, idStore: this.storeId, state: { [Op.in]: ['READY', 'BLOCKED', 'NEEDS_DECISION'] } }, transaction })
      await this.jobs.update({ status: restore, updatedAt: now }, { where: { id: jobId, idStore: this.storeId }, transaction })
    })
  }

  /**
   * Toma atómica del trabajo para procesarlo: la actualización está condicionada al estado visto, así que de dos
   * procesadores solo uno lo obtiene. Un PROCESSING sin latido en `leaseMs` se considera abandonado y se retoma.
   * Un comercio procesa un trabajo a la vez.
   */
  async claim (jobId: string, leaseMs: number): Promise<ImportJobRecord | null> {
    await this.ready()

    return await this.unit.transaction(async (_port, transaction) => {
      const job = await this.find({ id: jobId }, transaction)

      if (!job) return null
      const now = new Date()
      const fresh = (at: Date): boolean => now.getTime() - at.getTime() < leaseMs

      if (job.status !== 'QUEUED' && !(job.status === 'PROCESSING' && !fresh(job.updatedAt))) return null
      const others = await this.jobs.findAll({ attributes: ['id', 'updatedAt'], where: { idStore: this.storeId, status: 'PROCESSING', id: { [Op.ne]: jobId } }, raw: true, transaction }) as unknown as Row[]

      if (others.some(other => fresh(date(other.updatedAt) ?? new Date(0)))) return null
      const [changed] = await this.jobs.update({ status: 'PROCESSING', startedAt: job.startedAt ?? now, updatedAt: now }, { where: { id: jobId, idStore: this.storeId, status: job.status }, transaction })

      return changed === 1 ? await this.find({ id: jobId }, transaction) : null
    })
  }

  async markRows (jobId: string, marks: readonly RowMark[]): Promise<void> {
    if (marks.length === 0) return
    await this.unit.transaction(async (_port, transaction) => {
      const now = new Date()

      for (const mark of marks) {
        const where = { id: mark.id, jobId, idStore: this.storeId }

        await this.rows.update({
          state: mark.state, updatedAt: now,
          ...(mark.error !== undefined ? { error: mark.error } : {}),
          ...(mark.productId !== undefined ? { productId: mark.productId } : {}),
          ...(mark.result !== undefined ? { result: mark.result === null ? null : JSON.stringify(mark.result) } : {}),
          ...(mark.state === 'DONE' || mark.state === 'FAILED' ? { processedAt: now } : {})
        }, { where, transaction })
        if (mark.attempt) await this.rows.increment('attempts', { where, transaction })
      }
    })
  }

  async progress (jobId: string): Promise<ImportJobRecord> {
    return await this.unit.transaction(async (_port, transaction) => {
      const scope = { jobId, idStore: this.storeId }
      const done = await this.rows.count({ where: { ...scope, state: 'DONE' }, transaction })
      const failed = await this.rows.count({ where: { ...scope, state: 'FAILED' }, transaction })

      await this.jobs.update({ processedRows: done + failed, failedRows: failed, updatedAt: new Date() }, { where: { id: jobId, idStore: this.storeId }, transaction })

      return await this.find({ id: jobId }, transaction) ?? importFail('PRODUCT_IMPORT_NOT_FOUND', 'La importación no existe')
    })
  }

  async finish (jobId: string, patch: { status: JobStatus, report: ImportReport, error: string | null }): Promise<ImportJobRecord> {
    return await this.unit.transaction(async (_port, transaction) => {
      const job = await this.find({ id: jobId }, transaction) ?? importFail('PRODUCT_IMPORT_NOT_FOUND', 'La importación no existe')
      const now = new Date()

      // Una cancelación que llegó entretanto se respeta.
      await this.jobs.update({ status: job.status === 'CANCELLED' ? 'CANCELLED' : patch.status, report: JSON.stringify(patch.report), error: patch.error, finishedAt: now, updatedAt: now }, { where: { id: jobId, idStore: this.storeId }, transaction })

      return await this.find({ id: jobId }, transaction) ?? job
    })
  }

  /** Trabajos confirmados sin terminar (en cola o en proceso), del más antiguo al más nuevo. */
  async pendingJobs (): Promise<string[]> {
    await this.ready()
    const rows = await this.jobs.findAll({ attributes: ['id'], where: { idStore: this.storeId, status: { [Op.in]: ['QUEUED', 'PROCESSING'] } }, order: [['confirmedAt', 'ASC']], raw: true }) as unknown as Row[]

    return rows.map(row => String(row.id))
  }

  /** Texto contenido sin comodines: lo que escribe el usuario se busca literal. */
  private contains (column: string, needle: string) {
    const position = connect().getDialect() === 'postgres' ? 'strpos' : 'instr'

    return sqlWhere(fn(position, fn('lower', col(column)), needle), { [Op.gt]: 0 })
  }

  private where (jobId: string, selection: RowSelection): WhereOptions {
    const and: WhereOptions[] = [{ jobId, idStore: this.storeId }]

    if (selection.ids) and.push({ id: { [Op.in]: [...selection.ids] } })
    if (selection.states) and.push({ state: { [Op.in]: [...selection.states] } })
    if (selection.withoutProduct) and.push({ [Op.or]: [{ productId: null }, { action: { [Op.ne]: 'CREATE' } }] })
    if (selection.kind) and.push({ kind: selection.kind })
    if (selection.state) and.push({ state: selection.state })
    if (selection.stockMode) and.push({ stockMode: selection.stockMode })
    if (selection.profitStatus) and.push({ profitStatus: selection.profitStatus })
    if (selection.issueLevel === 'ERROR') and.push({ errorCount: { [Op.gt]: 0 } })
    if (selection.issueLevel === 'WARNING') and.push({ warningCount: { [Op.gt]: 0 } })
    if (selection.unresolvedCategory === true) and.push({ state: 'NEEDS_DECISION' }, this.contains('issues', '"code":"category_unresolved"'))
    if (selection.existingDecision) {
      // `issues` es JSON: se busca el código exacto de la incidencia, entre comillas.
      const codes = { STOCK: [EXISTING_STOCK_DECISION], PRICE: [EXISTING_PRICE_DECISION], ANY: [EXISTING_STOCK_DECISION, EXISTING_PRICE_DECISION] }[selection.existingDecision]

      and.push({ state: 'NEEDS_DECISION' }, { [Op.or]: codes.map(code => this.contains('issues', `"code":"${code.toLowerCase()}"`)) })
    }
    if (selection.category != null && foldName(selection.category) !== '') and.push({ categoryKey: foldName(selection.category) })
    if (selection.supplier != null && foldName(selection.supplier) !== '') and.push({ supplierKey: foldName(selection.supplier) })
    const search = foldName(selection.search).slice(0, 100)

    if (search !== '') {
      const plain = String(selection.search ?? '').trim().toLowerCase().slice(0, 100)

      and.push({ [Op.or]: [this.contains('nameKey', search), this.contains('barcode', plain), this.contains('sku', plain), this.contains('supplierSku', plain)] })
    }

    return { [Op.and]: and }
  }

  async rowsAfter (jobId: string, afterRowNumber: number, limit: number, selection: RowSelection = {}): Promise<ImportRowRecord[]> {
    const rows = await this.rows.findAll({
      attributes: ROW_ATTRIBUTES, where: { [Op.and]: [this.where(jobId, selection), { rowNumber: { [Op.gt]: afterRowNumber } }] }, order: [['rowNumber', 'ASC']], limit, raw: true
    }) as unknown as Row[]

    return rows.map(toRecord)
  }

  async listRows (jobId: string, filter: RowFilter, limit: number, offset: number): Promise<{ items: ImportRowRecord[], total: number }> {
    const where = this.where(jobId, filter)
    const [rows, total] = await Promise.all([
      this.rows.findAll({ attributes: ROW_ATTRIBUTES, where, order: [['rowNumber', 'ASC']], limit, offset, raw: true }) as unknown as Promise<Row[]>,
      this.rows.count({ where })
    ])

    return { items: rows.map(toRecord), total }
  }

  private values (record: Pick<ImportRowRecord, 'raw' | 'row' | 'decisions' | 'evaluation' | 'validatedHash'>, now: Date): Row {
    const { row, evaluation } = record

    return {
      raw: JSON.stringify(record.raw),
      name: row.name, nameKey: foldName(row.name) || null, barcode: row.barcode, sku: row.sku, category: row.category, categoryKey: foldName(row.category) || null,
      salePrice: row.salePrice, unitCost: row.unitCost, quantity: row.quantity, supplier: row.supplier, supplierKey: foldName(row.supplier) || null,
      supplierSku: row.supplierSku, taxCode: row.taxCode, purchaseTaxCode: row.purchaseTaxCode, costIncludesTax: row.costIncludesTax,
      decisions: JSON.stringify(record.decisions),
      kind: evaluation.kind, state: evaluation.state, action: evaluation.action, stockMode: evaluation.stockMode, quantityMode: evaluation.quantityMode,
      updateFields: JSON.stringify(evaluation.updateFields), matchProductId: evaluation.matchProductId, categoryId: evaluation.categoryId,
      createCategory: evaluation.createCategory, supplierId: evaluation.supplierId, linkSupplier: evaluation.linkSupplier, documentKey: evaluation.documentKey,
      adjustReason: evaluation.adjustReason, currentStock: evaluation.currentStock, resultingStock: evaluation.resultingStock, unitsIn: evaluation.unitsIn,
      issues: JSON.stringify(evaluation.issues),
      errorCount: evaluation.issues.filter(issue => issue.level === 'ERROR').length,
      warningCount: evaluation.issues.filter(issue => issue.level === 'WARNING').length,
      matches: JSON.stringify(evaluation.matches),
      profit: evaluation.profit === null ? null : JSON.stringify(evaluation.profit),
      profitStatus: evaluation.profit?.status ?? null,
      unresolvedCategory: evaluation.unresolvedCategory, unresolvedSupplier: evaluation.unresolvedSupplier,
      validatedHash: record.validatedHash, updatedAt: now
    }
  }

  /** Un solo INSERT … ON CONFLICT (id) DO UPDATE por lote: el borrador se reescribe sin una sentencia por fila. */
  async saveRows (jobId: string, records: readonly ImportRowRecord[], expected: readonly JobStatus[], read?: ReadonlyMap<string, string>): Promise<boolean> {
    if (records.length === 0) return true

    return await this.unit.transaction(async (_port, transaction) => {
      await this.required(jobId, transaction, expected)
      if (read) {
        const current = await this.rows.findAll({ attributes: ['id', 'raw', 'decisions'], where: { jobId, id: { [Op.in]: [...read.keys()] } }, raw: true, transaction }) as unknown as Row[]
        const same = current.filter(row => {
          const { raw, decisions } = toRecord(row)

          return read.get(String(row.id)) === rowFingerprint({ raw, decisions })
        })

        if (same.length !== read.size) return false
      }
      const now = new Date()

      await this.rows.bulkCreate(records.map(record => ({
        id: record.id, jobId, idStore: this.storeId, rowNumber: record.rowNumber, operationKey: record.operationKey, createdAt: now, ...this.values(record, now)
      })), { updateOnDuplicate: SAVED_COLUMNS, transaction })
      // Marca de avance: una validación en curso no se toma por abandonada.
      await this.jobs.update({ updatedAt: now }, { where: { id: jobId, idStore: this.storeId }, transaction })

      return true
    })
  }

  async codeProjection (jobId: string): Promise<Array<{ rowNumber: number, name: string | null, barcode: string | null, sku: string | null, salePrice: string | null, unitCost: string | null }>> {
    const rows = await this.rows.findAll({ attributes: ['rowNumber', 'name', 'barcode', 'sku', 'raw'], where: { jobId, idStore: this.storeId }, raw: true }) as unknown as Row[]

    return rows.map(row => {
      const raw = json<Partial<RawRow>>(row.raw, {})

      return { rowNumber: Number(row.rowNumber), name: raw.name ?? null, barcode: text(row.barcode), sku: text(row.sku), salePrice: raw.salePrice ?? null, unitCost: raw.unitCost ?? null }
    })
  }

  async summaryFacts (jobId: string): Promise<SummaryFacts[]> {
    const rows = await this.rows.findAll({
      attributes: ['kind', 'state', 'action', 'stockMode', 'errorCount', 'warningCount', 'unitsIn', 'documentKey', 'unresolvedCategory', 'unresolvedSupplier', 'category', 'supplier', 'createCategory', 'linkSupplier', 'profit'],
      where: { jobId, idStore: this.storeId }, raw: true
    }) as unknown as Row[]

    return rows.map(row => ({
      kind: String(row.kind) as SummaryFacts['kind'], state: String(row.state) as SummaryFacts['state'], action: String(row.action) as SummaryFacts['action'],
      stockMode: String(row.stockMode) as SummaryFacts['stockMode'], errorCount: Number(row.errorCount), warningCount: Number(row.warningCount),
      unitsIn: Number(row.unitsIn), documentKey: text(row.documentKey), unresolvedCategory: text(row.unresolvedCategory), unresolvedSupplier: text(row.unresolvedSupplier),
      category: text(row.category), supplier: text(row.supplier), createCategory: bool(row.createCategory), linkSupplier: bool(row.linkSupplier),
      profit: json<SummaryFacts['profit']>(row.profit, null)
    }))
  }
}
