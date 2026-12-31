import { randomUUID } from 'node:crypto'

import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'
import { col, fn, Op, type Transaction, UniqueConstraintError, where as sqlWhere, type WhereOptions } from 'sequelize'

import type { ImportReport } from '../../application/import-files'
import type { ProcessingStore, RowMark } from '../../application/supplier-import.processor'
import {
  type ImportActor, type ImportJobRecord, type ImportJobStore, type ImportRowRecord, municipalityKey, retryable, type RowFilter, rowFingerprint, type RowSelection
} from '../../application/supplier-import.service'
import { documentKey } from '../../domain/evaluate-row'
import {
  EMPTY_RAW, foldText, importFail, type ImportJobContext, type ImportSummary, type JobStatus, MAX_ROWS_PER_JOB, type RawRow, type RowDecisions, type RowEvaluation, type RowResult, type SummaryFacts
} from '../../domain/supplier-import'
import { SequelizeSupplierImportJobModel, SequelizeSupplierImportRowModel } from '../db/sequelize/models/sequelize-supplier-import.models'

type Row = Record<string, unknown>

const JOB_ATTRIBUTES = ['id', 'status', 'fileName', 'totalRows', 'processedRows', 'failedRows', 'summary', 'report', 'error', 'createdBy', 'createdByName', 'context', 'startedAt', 'confirmedAt', 'finishedAt', 'createdAt', 'updatedAt']
const ROW_ATTRIBUTES = ['id', 'jobId', 'rowNumber', 'operationKey', 'raw', 'decisions', 'evaluation', 'state', 'thirdPartyId', 'result', 'error']
/** Columnas que reescribe una evaluación; la identidad de la fila y lo ya procesado no cambian. */
const SAVED_COLUMNS = ['raw', 'decisions', 'evaluation', 'documentKey', 'searchKey', 'kind', 'state', 'action', 'errorCount', 'warningCount', 'municipalityPending', 'municipalityKey', 'vatPending', 'updatedAt'] as const
/** Una validación que no avanza en este tiempo se considera abandonada (proceso caído) y se puede retomar. */
const STALE_VALIDATION_MS = 2 * 60_000
const BUSY = 'La importación se está validando. Espera un momento e inténtalo de nuevo.'
const json = <T>(value: unknown, fallback: T): T => {
  if (typeof value !== 'string' || value === '') return fallback
  try { return JSON.parse(value) as T } catch { return fallback }
}
const date = (value: unknown): Date | null => (value === null || value === undefined ? null : value instanceof Date ? value : new Date(String(value)))
const text = (value: unknown): string | null => (value === null || value === undefined ? null : String(value))
const bool = (value: unknown): boolean => value === true || value === 1 || value === '1'
const toJob = (row: Row): ImportJobRecord => ({
  id: String(row.id), status: String(row.status) as JobStatus, fileName: String(row.fileName), totalRows: Number(row.totalRows), processedRows: Number(row.processedRows), failedRows: Number(row.failedRows),
  summary: json<ImportSummary | null>(row.summary, null), report: json<ImportReport | null>(row.report, null), error: text(row.error), createdBy: String(row.createdBy), createdByName: text(row.createdByName),
  context: json<ImportJobContext | null>(row.context, null), startedAt: date(row.startedAt), confirmedAt: date(row.confirmedAt), finishedAt: date(row.finishedAt),
  createdAt: date(row.createdAt) ?? new Date(0), updatedAt: date(row.updatedAt) ?? new Date(0)
})
/** Fila recién subida, antes de validar: nada se procesa hasta que el trabajo se valide. */
const UNVALIDATED: RowEvaluation = {
  kind: 'NEW', state: 'NEEDS_DECISION', action: 'SKIP', values: {}, match: null, changes: [], issues: [], municipalityLabel: null, municipalityPending: null, municipalityOptions: [], vatPending: false,
  flags: { vatResponsible: false, incResponsible: false, largeTaxpayer: false, selfWithholder: false, simpleRegime: false, invoicingObligation: false }
}
const toRecord = (row: Row): ImportRowRecord => ({
  id: String(row.id), jobId: String(row.jobId), rowNumber: Number(row.rowNumber), operationKey: String(row.operationKey),
  raw: { ...EMPTY_RAW, ...json<Partial<RawRow>>(row.raw, {}) }, decisions: json<RowDecisions>(row.decisions, {}),
  // El estado de la columna manda: al procesar cambia sin reescribir la evaluación.
  evaluation: { ...json<RowEvaluation>(row.evaluation, UNVALIDATED), state: String(row.state) as RowEvaluation['state'] },
  thirdPartyId: text(row.thirdPartyId), result: json<RowResult | null>(row.result, null), error: text(row.error)
})
const valuesOf = ({ raw, decisions, evaluation }: Pick<ImportRowRecord, 'raw' | 'decisions' | 'evaluation'>, now: Date): Record<typeof SAVED_COLUMNS[number], unknown> => ({
  raw: JSON.stringify(raw), decisions: JSON.stringify(decisions), evaluation: JSON.stringify(evaluation), documentKey: documentKey(raw),
  searchKey: [foldText(raw.name), foldText(raw.tradeName), foldText(evaluation.match?.name), raw.docNumber?.replace(/[\s.,]/g, '').toLowerCase()].filter(Boolean).join(' | '),
  kind: evaluation.kind, state: evaluation.state, action: evaluation.action,
  errorCount: evaluation.issues.filter(({ level }) => level === 'ERROR').length, warningCount: evaluation.issues.filter(({ level }) => level === 'WARNING').length,
  municipalityPending: evaluation.municipalityPending, municipalityKey: municipalityKey(evaluation.municipalityPending), vatPending: evaluation.vatPending, updatedAt: now
})

/** Borradores y trabajos del comercio: tablas del esquema del tenant, siempre acotadas por `idStore`. */
export class SequelizeSupplierImportRepository implements ImportJobStore, ProcessingStore {
  private readonly unit: SequelizeCashRepository

  private readonly tenant: string

  constructor (private readonly storeId: string) {
    this.unit = new SequelizeCashRepository(storeId)
    this.tenant = getTenantName(storeId)
  }

  private get jobs () { return SequelizeSupplierImportJobModel.schema(this.tenant) }

  private get rows () { return SequelizeSupplierImportRowModel.schema(this.tenant) }

  private scope (jobId: string) { return { jobId, idStore: this.storeId } }

  private async write<T> (run: (transaction: Transaction) => Promise<T>): Promise<T> {
    return await this.unit.transaction(async (_port, transaction) => await run(transaction))
  }

  private async find (where: WhereOptions, transaction?: Transaction): Promise<ImportJobRecord | null> {
    const row = await this.jobs.findOne({ attributes: JOB_ATTRIBUTES, where: { ...where, idStore: this.storeId }, raw: true, transaction }) as unknown as Row | null

    return row ? toJob(row) : null
  }

  private async existing (id: string, transaction?: Transaction): Promise<ImportJobRecord> {
    return await this.find({ id }, transaction) ?? importFail('SUPPLIER_IMPORT_NOT_FOUND', 'La importación no existe')
  }

  /**
   * Trabajo en uno de los estados esperados, bloqueado hasta terminar la transacción: en Postgres serializa lotes repetidos
   * y ediciones simultáneas (en SQLite la escritura ya es en serie).
   */
  private async required (id: string, transaction: Transaction, expected: readonly JobStatus[]): Promise<ImportJobRecord> {
    await this.jobs.findOne({ attributes: ['id'], where: { id, idStore: this.storeId }, lock: transaction.LOCK.UPDATE, raw: true, transaction })
    const job = await this.existing(id, transaction)

    if (expected.includes(job.status)) return job

    return job.status === 'VALIDATING' ? importFail('SUPPLIER_IMPORT_BUSY', BUSY) : importFail('SUPPLIER_IMPORT_NOT_EDITABLE', 'Esta importación ya no se puede modificar')
  }

  /**
   * Cambia el trabajo solo si sigue en el estado visto; false = otro proceso se adelantó. Sin valores solo deja latido:
   * `idStore` acompaña porque Sequelize descarta en silencio una actualización que solo trae `updatedAt`.
   */
  private async set (id: string, values: Row, transaction: Transaction, status?: JobStatus): Promise<boolean> {
    const [changed] = await this.jobs.update({ idStore: this.storeId, updatedAt: new Date(), ...values }, { where: { id, idStore: this.storeId, ...(status ? { status } : {}) }, transaction })

    return changed === 1
  }

  async getJob (id: string): Promise<ImportJobRecord | null> { return await this.find({ id }) }

  async createJob ({ idempotencyKey, fileName, actor }: { idempotencyKey: string, fileName: string, actor: ImportActor }): Promise<ImportJobRecord> {
    try {
      return await this.write(async transaction => {
        const known = await this.find({ idempotencyKey }, transaction)

        if (known) return known
        const id = randomUUID()
        const now = new Date()

        await this.jobs.create({ id, idStore: this.storeId, status: 'PENDING', fileName, idempotencyKey, createdBy: actor.id, createdByName: actor.name?.slice(0, 150) ?? null, createdAt: now, updatedAt: now }, { transaction })

        return await this.existing(id, transaction)
      })
    } catch (caught) {
      // Dos peticiones con la misma clave a la vez: la segunda devuelve el trabajo de la primera.
      const known = caught instanceof UniqueConstraintError ? await this.find({ idempotencyKey }) : null

      if (known) return known
      throw caught
    }
  }

  async listJobs (limit: number, offset: number): Promise<{ items: ImportJobRecord[], total: number }> {
    const where = { idStore: this.storeId }
    const [rows, total] = await Promise.all([
      this.jobs.findAll({ attributes: JOB_ATTRIBUTES, where, order: [['createdAt', 'DESC'], ['id', 'ASC']], limit, offset, raw: true }) as unknown as Promise<Row[]>, this.jobs.count({ where })
    ])

    return { items: rows.map(toJob), total }
  }

  async appendRows (jobId: string, entries: ReadonlyArray<{ rowNumber: number, raw: RawRow }>): Promise<ImportJobRecord> {
    return await this.write(async transaction => {
      const job = await this.unconfirmed(jobId, transaction)

      // Una validación abandonada (se cerró la app o el servidor) no impide volver a cargar el mismo archivo.
      if (this.validating(job)) importFail('SUPPLIER_IMPORT_BUSY', BUSY)
      const now = new Date()

      await this.rows.destroy({ where: { ...this.scope(jobId), rowNumber: { [Op.in]: entries.map(({ rowNumber }) => rowNumber) } }, transaction })
      await this.rows.bulkCreate(entries.map(({ rowNumber, raw }) => ({
        id: randomUUID(), ...this.scope(jobId), rowNumber, operationKey: `sup-${jobId}-${rowNumber}`, createdAt: now, ...valuesOf({ raw, decisions: {}, evaluation: UNVALIDATED }, now)
      })), { transaction })
      const totalRows = await this.rows.count({ where: this.scope(jobId), transaction })

      if (totalRows > MAX_ROWS_PER_JOB) importFail('SUPPLIER_IMPORT_TOO_MANY_ROWS', `Una importación admite máximo ${MAX_ROWS_PER_JOB.toLocaleString('es-CO')} proveedores. Divide el archivo.`)
      // Filas nuevas: el resumen anterior ya no describe el trabajo.
      await this.set(jobId, { status: 'PENDING', totalRows, summary: null }, transaction)

      return await this.existing(jobId, transaction)
    })
  }

  async claimValidation (jobId: string): Promise<ImportJobRecord> {
    return await this.write(async transaction => {
      const job = await this.unconfirmed(jobId, transaction)

      if (this.validating(job) || !await this.set(jobId, { status: 'VALIDATING' }, transaction, job.status)) importFail('SUPPLIER_IMPORT_BUSY', BUSY)

      return { ...job, status: 'VALIDATING' }
    })
  }

  /** Un trabajo confirmado ya guardó proveedores: un reintento interrumpido no lo devuelve a borrador. */
  private async unconfirmed (id: string, transaction: Transaction): Promise<ImportJobRecord> {
    const job = await this.required(id, transaction, ['PENDING', 'VALIDATING'])

    return job.confirmedAt === null ? job : importFail('SUPPLIER_IMPORT_NOT_EDITABLE', 'Esta importación ya se confirmó')
  }

  private validating (job: ImportJobRecord): boolean { return job.status === 'VALIDATING' && Date.now() - job.updatedAt.getTime() < STALE_VALIDATION_MS }

  async updateJob (jobId: string, patch: { status?: JobStatus, summary?: ImportSummary | null }, expected: readonly JobStatus[]): Promise<ImportJobRecord> {
    return await this.write(async transaction => {
      await this.required(jobId, transaction, expected)
      await this.set(jobId, { ...(patch.status ? { status: patch.status } : {}), ...(patch.summary !== undefined ? { summary: patch.summary === null ? null : JSON.stringify(patch.summary) } : {}) }, transaction)

      return await this.existing(jobId, transaction)
    })
  }

  async discard (jobId: string): Promise<ImportJobRecord> {
    return await this.write(async transaction => {
      const job = await this.unconfirmed(jobId, transaction)

      if (this.validating(job)) importFail('SUPPLIER_IMPORT_BUSY', BUSY)
      // El borrador descartado no deja filas; el trabajo queda en el historial como cancelado.
      await this.rows.destroy({ where: this.scope(jobId), transaction })
      await this.set(jobId, { status: 'CANCELLED', summary: null, finishedAt: new Date() }, transaction)

      return await this.existing(jobId, transaction)
    })
  }

  async queue (jobId: string, { context, skipPending }: { context: ImportJobContext, skipPending: boolean }): Promise<ImportJobRecord> {
    return await this.write(async transaction => {
      await this.required(jobId, transaction, ['VALIDATING'])
      const now = new Date()

      if (skipPending) {
        await this.rows.update({ state: 'SKIPPED', error: 'Omitida al confirmar: tenía errores sin corregir.', updatedAt: now }, { where: { ...this.scope(jobId), state: 'BLOCKED' }, transaction })
        await this.rows.update({ state: 'SKIPPED', error: 'Omitida al confirmar: faltaba una decisión.', updatedAt: now }, { where: { ...this.scope(jobId), state: 'NEEDS_DECISION' }, transaction })
      }
      await this.set(jobId, { status: 'QUEUED', context: JSON.stringify(context), confirmedAt: now, startedAt: null, finishedAt: null, processedRows: 0, failedRows: 0, report: null, error: null }, transaction)

      return await this.existing(jobId, transaction)
    })
  }

  async cancel (jobId: string): Promise<ImportJobRecord> {
    return await this.write(async transaction => {
      const job = await this.existing(jobId, transaction)

      if (job.status !== 'QUEUED' && job.status !== 'PROCESSING') importFail('SUPPLIER_IMPORT_NOT_CANCELLABLE', 'Solo se cancela una importación en cola o en proceso')
      const now = new Date()

      // La fila que esté a mitad termina y deja su estado real; lo demás ya no se procesa.
      await this.rows.update({ state: 'SKIPPED', error: 'No se guardó: la importación se canceló.', updatedAt: now }, { where: { ...this.scope(jobId), state: 'READY' }, transaction })
      if (!await this.set(jobId, { status: 'CANCELLED', finishedAt: now }, transaction, job.status)) importFail('SUPPLIER_IMPORT_NOT_CANCELLABLE', 'La importación acaba de cambiar de estado. Vuelve a intentarlo.')

      return await this.existing(jobId, transaction)
    })
  }

  async reopen (jobId: string): Promise<ImportJobRecord> {
    return await this.write(async transaction => {
      const job = await this.existing(jobId, transaction)

      if (this.validating(job)) importFail('SUPPLIER_IMPORT_BUSY', BUSY)
      if (!retryable(job) || !await this.set(jobId, { status: 'VALIDATING' }, transaction, job.status)) {
        importFail('SUPPLIER_IMPORT_NOT_RETRYABLE', 'Solo se reintentan importaciones terminadas con filas fallidas')
      }

      return { ...job, status: 'VALIDATING' }
    })
  }

  async requeue (jobId: string, input: { context: ImportJobContext, stillFailing: ReadonlyArray<{ id: string, error: string }>, restore: JobStatus }): Promise<{ job: ImportJobRecord, ready: number }> {
    return await this.write(async transaction => {
      await this.required(jobId, transaction, ['VALIDATING'])
      const now = new Date()

      for (const { id, error } of input.stillFailing) await this.rows.update({ state: 'FAILED', error, updatedAt: now }, { where: { ...this.scope(jobId), id }, transaction })
      await this.rows.update({ error: null }, { where: { ...this.scope(jobId), state: 'READY' }, transaction })
      const ready = await this.rows.count({ where: { ...this.scope(jobId), state: 'READY' }, transaction })
      const counters = await this.counters(jobId, transaction)

      await this.set(jobId, { ...counters, ...(ready === 0 ? { status: input.restore } : { status: 'QUEUED', context: JSON.stringify(input.context), startedAt: null, finishedAt: null, error: null }) }, transaction)

      return { job: await this.existing(jobId, transaction), ready }
    })
  }

  async abortRetry (jobId: string, restore: JobStatus): Promise<void> {
    await this.write(async transaction => {
      await this.required(jobId, transaction, ['VALIDATING'])
      const pending = { ...this.scope(jobId), state: { [Op.in]: ['READY', 'BLOCKED', 'NEEDS_DECISION'] } }

      await this.rows.update({ error: 'El reintento se interrumpió antes de guardarlo.' }, { where: { ...pending, error: null }, transaction })
      await this.rows.update({ state: 'FAILED', updatedAt: new Date() }, { where: pending, transaction })
      await this.set(jobId, { status: restore, ...await this.counters(jobId, transaction) }, transaction)
    })
  }

  /** Un comercio procesa una importación a la vez; de dos procesadores, solo uno obtiene el trabajo. */
  async claim (jobId: string, leaseMs: number): Promise<ImportJobRecord | null> {
    return await this.write(async transaction => {
      const job = await this.find({ id: jobId }, transaction)

      if (!job) return null
      const now = new Date()
      const fresh = (at: Date): boolean => now.getTime() - at.getTime() < leaseMs

      if (job.status !== 'QUEUED' && !(job.status === 'PROCESSING' && !fresh(job.updatedAt))) return null
      const others = await this.jobs.findAll({ attributes: ['updatedAt'], where: { idStore: this.storeId, status: 'PROCESSING', id: { [Op.ne]: jobId } }, raw: true, transaction }) as unknown as Row[]

      if (others.some(other => fresh(date(other.updatedAt) ?? new Date(0)))) return null
      if (!await this.set(jobId, { status: 'PROCESSING', startedAt: job.startedAt ?? now, updatedAt: now }, transaction, job.status)) return null

      return await this.find({ id: jobId }, transaction)
    })
  }

  async markRow (jobId: string, mark: RowMark): Promise<void> {
    await this.write(async transaction => {
      const now = new Date()

      await this.rows.update({
        state: mark.state, updatedAt: now, processedAt: now, error: mark.error ?? null,
        ...(mark.thirdPartyId !== undefined ? { thirdPartyId: mark.thirdPartyId } : {}), ...(mark.result ? { result: JSON.stringify(mark.result) } : {})
      }, { where: { ...this.scope(jobId), id: mark.id }, transaction })
      // Latido por fila: un lote lento no se toma por abandonado.
      await this.set(jobId, {}, transaction)
    })
  }

  private async counters (jobId: string, transaction: Transaction): Promise<{ processedRows: number, failedRows: number }> {
    const done = await this.rows.count({ where: { ...this.scope(jobId), state: 'DONE' }, transaction })
    const failedRows = await this.rows.count({ where: { ...this.scope(jobId), state: 'FAILED' }, transaction })

    return { processedRows: done + failedRows, failedRows }
  }

  async progress (jobId: string): Promise<ImportJobRecord> {
    return await this.write(async transaction => {
      await this.set(jobId, await this.counters(jobId, transaction), transaction)

      return await this.existing(jobId, transaction)
    })
  }

  async finish (jobId: string, patch: { status: JobStatus, report: ImportReport, error: string | null }): Promise<ImportJobRecord> {
    return await this.write(async transaction => {
      const job = await this.existing(jobId, transaction)

      await this.set(jobId, { status: job.status === 'CANCELLED' ? 'CANCELLED' : patch.status, report: JSON.stringify(patch.report), error: patch.error, finishedAt: new Date() }, transaction)

      return await this.existing(jobId, transaction)
    })
  }

  /** Trabajos confirmados sin terminar, del más antiguo al más nuevo. */
  async pendingJobs (): Promise<string[]> {
    // Una caída a mitad de un reintento deja el trabajo validándose sin nadie que lo termine: vuelve a poder reintentarse.
    const interrupted = await this.jobs.findAll({ attributes: ['id'], where: { idStore: this.storeId, status: 'VALIDATING', confirmedAt: { [Op.ne]: null } }, raw: true }) as unknown as Row[]

    for (const { id } of interrupted) await this.abortRetry(String(id), 'FAILED')
    // Un borrador que se estaba validando vuelve a quedar editable.
    await this.jobs.update({ status: 'PENDING' }, { where: { idStore: this.storeId, status: 'VALIDATING', confirmedAt: null } })
    const rows = await this.jobs.findAll({ attributes: ['id'], where: { idStore: this.storeId, status: { [Op.in]: ['QUEUED', 'PROCESSING'] } }, order: [['confirmedAt', 'ASC']], raw: true }) as unknown as Row[]

    return rows.map(({ id }) => String(id))
  }

  private where (jobId: string, selection: RowSelection): WhereOptions {
    const and: WhereOptions[] = [this.scope(jobId)]

    if (selection.ids) and.push({ id: { [Op.in]: [...selection.ids] } })
    if (selection.documentKeys) and.push({ documentKey: { [Op.in]: [...selection.documentKeys] } })
    if (selection.states) and.push({ state: { [Op.in]: [...selection.states] } })
    if (selection.kind) and.push({ kind: selection.kind })
    if (selection.state) and.push({ state: selection.state })
    if (selection.issueLevel === 'ERROR') and.push({ errorCount: { [Op.gt]: 0 } })
    if (selection.issueLevel === 'WARNING') and.push({ warningCount: { [Op.gt]: 0 } })
    if (selection.vatPending === true) and.push({ vatPending: true, state: { [Op.ne]: 'SKIPPED' } })
    const municipality = municipalityKey(selection.municipality)

    if (municipality !== null) and.push({ municipalityKey: municipality })
    // Texto contenido sin comodines: lo que escribe el usuario se busca literal.
    const position = connect().getDialect() === 'postgres' ? 'strpos' : 'instr'
    const name = foldText(selection.search).slice(0, 100)
    const number = String(selection.search ?? '').replace(/[\s.,]/g, '').toLowerCase().slice(0, 100)

    if (name !== '') and.push({ [Op.or]: [name, number].map(needle => sqlWhere(fn(position, col('searchKey'), needle), { [Op.gt]: 0 })) })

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
      this.rows.findAll({ attributes: ROW_ATTRIBUTES, where, order: [['rowNumber', 'ASC']], limit, offset, raw: true }) as unknown as Promise<Row[]>, this.rows.count({ where })
    ])

    return { items: rows.map(toRecord), total }
  }

  /** Un solo INSERT … ON CONFLICT (id) DO UPDATE por lote. */
  async saveRows (jobId: string, records: readonly ImportRowRecord[], expected: readonly JobStatus[], read: ReadonlyMap<string, string>): Promise<boolean> {
    if (records.length === 0) return true

    return await this.write(async transaction => {
      await this.required(jobId, transaction, expected)
      const current = await this.rows.findAll({ attributes: ROW_ATTRIBUTES, where: { ...this.scope(jobId), id: { [Op.in]: [...read.keys()] } }, raw: true, transaction }) as unknown as Row[]

      if (current.filter(row => read.get(String(row.id)) === rowFingerprint(toRecord(row))).length !== read.size) return false
      const now = new Date()

      await this.rows.bulkCreate(records.map(record => ({
        id: record.id, ...this.scope(jobId), rowNumber: record.rowNumber, operationKey: record.operationKey, createdAt: now, ...valuesOf(record, now)
      })), { updateOnDuplicate: [...SAVED_COLUMNS] as never, transaction })
      // Marca de avance: una validación en curso no se toma por abandonada.
      await this.set(jobId, {}, transaction)

      return true
    })
  }

  async documentKeys (jobId: string): Promise<Array<{ rowNumber: number, documentKey: string | null, skipped: boolean }>> {
    const rows = await this.rows.findAll({ attributes: ['rowNumber', 'documentKey', 'decisions'], where: this.scope(jobId), order: [['rowNumber', 'ASC']], raw: true }) as unknown as Row[]

    return rows.map(row => ({ rowNumber: Number(row.rowNumber), documentKey: text(row.documentKey), skipped: json<RowDecisions>(row.decisions, {}).action === 'SKIP' }))
  }

  async summaryFacts (jobId: string): Promise<SummaryFacts[]> {
    const rows = await this.rows.findAll({ attributes: ['kind', 'state', 'action', 'municipalityPending', 'vatPending'], where: this.scope(jobId), raw: true }) as unknown as Row[]

    return rows.map(row => ({ kind: row.kind, state: row.state, action: row.action, municipalityPending: text(row.municipalityPending), vatPending: bool(row.vatPending) }) as SummaryFacts)
  }
}
