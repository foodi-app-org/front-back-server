import { createHash } from 'node:crypto'

import {
 importFail, type ImportJobContext, type JobStatus, PROCESS_BATCH, type RowResult, type RowState
} from '../domain/supplier-import'
import { buildImportReport } from './import-files'
import {
 type ImportJobRecord, type ImportJobStore, type ImportRowRecord, readAll
} from './supplier-import.service'

export interface RowMark { id: string, state: RowState, error?: string | null, thirdPartyId?: string | null, result?: RowResult | null }

export interface ProcessingStore extends Pick<ImportJobStore, 'getJob' | 'rowsAfter' | 'finish'> {
  /** Toma atómica: QUEUED, o PROCESSING sin latido en `leaseMs`. null si otro procesador lo tiene o el comercio está ocupado. */
  claim: (jobId: string, leaseMs: number) => Promise<ImportJobRecord | null>
  /** Marca una fila; deja latido en el trabajo. */
  markRow: (jobId: string, mark: RowMark) => Promise<void>
  progress: (jobId: string) => Promise<ImportJobRecord>
}

/** Escrituras en el directorio con los casos de uso de proveedores. Repetirlas con la misma fila no duplica nada. */
export interface SupplierWriter {
  create: (id: string, row: ImportRowRecord, actorId: string) => Promise<void>
  update: (id: string, row: ImportRowRecord, actorId: string) => Promise<void>
}

export interface ProcessorOptions {
  leaseMs?: number
  batch?: number
  /** Cede el turno entre filas (ventas y otras escrituras pasan entre transacciones). */
  pause?: () => Promise<void>
  onProgress?: (job: ImportJobRecord) => void
  /** Solo pruebas: simula la caída del proceso antes de la siguiente fila. */
  crashBefore?: (rowsDone: number) => boolean
  log?: (message: string) => void
}

export const DEFAULT_LEASE_MS = 30_000

/** Id determinista del proveedor de una fila: reanudar o reintentar nunca crea un segundo proveedor. */
export function supplierIdOf (operationKey: string): string {
  const hex = createHash('sha256').update(`supplier-import:${operationKey}`).digest('hex')

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/** Motivo para el comerciante. Los errores de negocio ya traen su mensaje; lo inesperado no expone detalles internos. */
export function failureMessage (error: unknown): string {
  const known = error as { code?: unknown, message?: unknown, name?: unknown } | null

  if ((known?.name === 'ThirdPartyError' || known?.name === 'SupplierImportError') && typeof known.message === 'string' && known.message !== '') return known.message

  return 'No se pudo guardar el proveedor por un error inesperado. Inténtalo de nuevo.'
}

class Crash extends Error {}

/** Procesa un trabajo confirmado, una fila a la vez. Cada fila termina DONE o FAILED; una fila DONE no se repite. */
export class SupplierImportProcessor {
  private done = 0

  constructor (private readonly store: ProcessingStore, private readonly writer: SupplierWriter, private readonly options: ProcessorOptions = {}) {}

  /** null si otro procesador tiene el trabajo o no está en cola. */
  async run (jobId: string): Promise<ImportJobRecord | null> {
    const job = await this.store.claim(jobId, this.options.leaseMs ?? DEFAULT_LEASE_MS)

    if (!job) return null
    try {
      await this.rows(job, job.context ?? importFail('SUPPLIER_IMPORT_CONTEXT_MISSING', 'El trabajo no tiene datos de confirmación'))

      return await this.finalize(jobId, null)
    } catch (error) {
      if (error instanceof Crash) return await this.store.getJob(jobId)
      this.options.log?.(`[supplier-import] job ${jobId}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)

      return await this.finalize(jobId, 'La importación se detuvo por un error inesperado. Lo ya guardado se conserva; puedes reintentar lo que falta.')
    }
  }

  private async rows (job: ImportJobRecord, context: ImportJobContext): Promise<void> {
    for (let after = 0; ;) {
      const page = await this.store.rowsAfter(job.id, after, this.options.batch ?? PROCESS_BATCH, { states: ['READY'] })

      if (page.length === 0) return
      after = page[page.length - 1].rowNumber
      for (const row of page) {
        if (this.options.crashBefore?.(this.done)) throw new Crash()
        // Una cancelación se respeta antes de cada fila.
        if ((await this.store.getJob(job.id))?.status !== 'PROCESSING') return
        await this.store.markRow(job.id, await this.write(row, context))
        this.done += 1
        await (this.options.pause?.() ?? new Promise<void>(resolve => { setImmediate(resolve) }))
      }
      this.options.onProgress?.(await this.store.progress(job.id))
    }
  }

  private async write (row: ImportRowRecord, { actorId, capabilities }: ImportJobContext): Promise<RowMark> {
    const { action, match } = row.evaluation

    try {
      if (!(action === 'CREATE' ? capabilities.createSuppliers : capabilities.updateSuppliers)) importFail('SUPPLIER_IMPORT_FORBIDDEN', 'No tienes permiso para guardar este proveedor.')
      if (action === 'CREATE') {
        const id = supplierIdOf(row.operationKey)

        await this.writer.create(id, row, actorId)

        return { id: row.id, state: 'DONE', error: null, thirdPartyId: id, result: { created: true, updated: false, restored: false } }
      }
      const id = match?.id ?? importFail('SUPPLIER_IMPORT_ROW_INVALID', 'La fila no tiene un proveedor para actualizar.')

      await this.writer.update(id, row, actorId)

      return { id: row.id, state: 'DONE', error: null, thirdPartyId: id, result: { created: false, updated: true, restored: row.evaluation.kind === 'ARCHIVED' } }
    } catch (error) {
      this.options.log?.(`[supplier-import] row ${row.rowNumber} of ${row.jobId}: ${error instanceof Error ? error.message : String(error)}`)

      return { id: row.id, state: 'FAILED', error: failureMessage(error) }
    }
  }

  private async finalize (jobId: string, fatal: string | null): Promise<ImportJobRecord> {
    const job = await this.store.progress(jobId)
    const report = buildImportReport(job, await readAll(this.store, jobId), new Date())
    const status: JobStatus = job.status === 'CANCELLED' ? 'CANCELLED' : fatal !== null ? 'FAILED' : report.failed > 0 ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED'
    const finished = await this.store.finish(jobId, { status, report, error: fatal })

    this.options.onProgress?.(finished)

    return finished
  }
}
