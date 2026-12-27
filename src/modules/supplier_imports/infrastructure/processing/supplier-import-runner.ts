import type { PubSub } from 'graphql-subscriptions'

import type { DomainEvent, DomainSubscriber } from '@shared/domain/EventBus'
import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { eventBus } from '@shared/infrastructure/event-bus'
import { LogDanger } from '@shared/utils/logger.utils'

import { type ProcessorOptions, SupplierImportProcessor } from '../../application/supplier-import.processor'
import type { ImportJobRecord } from '../../application/supplier-import.service'
import { ThirdPartySupplierWriter } from '../repositories/sequelize-supplier-directory'
import { SequelizeSupplierImportRepository } from '../repositories/sequelize-supplier-import.repository'

export const SUPPLIER_IMPORT_PROGRESS_EVENT = 'supplier-import.progress'
export const supplierImportTopic = (storeId: string): string => `${SUPPLIER_IMPORT_PROGRESS_EVENT}:${storeId}`

export interface SupplierImportProgressPayload { storeId: string, jobId: string, status: string, totalRows: number, processedRows: number, failedRows: number }
interface SupplierImportProgressEvent extends DomainEvent<SupplierImportProgressPayload> { readonly name: typeof SUPPLIER_IMPORT_PROGRESS_EVENT }

export const progressOf = (storeId: string, job: ImportJobRecord): SupplierImportProgressPayload =>
  ({ storeId, jobId: job.id, status: job.status, totalRows: job.totalRows, processedRows: job.processedRows, failedRows: job.failedRows })

const text = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** El avance ya está confirmado en la base: un aviso que falle no puede fallar el procesamiento. */
function publishProgress (storeId: string, job: ImportJobRecord): void {
  try {
    eventBus.publish({ name: SUPPLIER_IMPORT_PROGRESS_EVENT, occurredOn: new Date(), payload: progressOf(storeId, job) } as SupplierImportProgressEvent)
  } catch (error) { LogDanger(`[supplier-import] progress notice failed for store ${storeId}: ${text(error)}`) }
}

export function supplierImportProgressSubscriber (pubsub: PubSub): DomainSubscriber<SupplierImportProgressEvent> {
  return {
    eventName: SUPPLIER_IMPORT_PROGRESS_EVENT,
    options: { type: 'light', concurrency: 1, retry: 0 },
    handler: async event => { if (event.payload) await pubsub.publish(supplierImportTopic(event.payload.storeId), event.payload) }
  }
}

/** Procesador del comercio con sus adaptadores reales; publica el avance tras cada lote y al terminar. */
export const createSupplierImportProcessor = (storeId: string, options: ProcessorOptions = {}): SupplierImportProcessor =>
  new SupplierImportProcessor(new SequelizeSupplierImportRepository(storeId), new ThirdPartySupplierWriter(storeId), {
    onProgress: job => { publishProgress(storeId, job) }, log: message => { LogDanger(message) }, ...options
  })

const RETRY_MS = 10_000
/** Un error permanente (comercio borrado, tablas ausentes) no se reintenta sin fin: queda para el próximo arranque. */
const MAX_ERRORS = 8
let started = false
/** Un trabajo a la vez por comercio: cada comercio encadena los suyos. */
const chains = new Map<string, Promise<void>>()

/**
 * Encola un trabajo confirmado. La cola real es la tabla de trabajos: sin procesador iniciado no hace nada y el trabajo
 * se toma al arrancar. Si otro proceso lo tiene o el comercio está ocupado, se reintenta más tarde.
 */
export function enqueueSupplierImport (storeId: string, jobId: string, errors = 0): void {
  if (!started) return
  const retryLater = (failures: number): void => { setTimeout(() => { enqueueSupplierImport(storeId, jobId, failures) }, RETRY_MS * 2 ** Math.min(failures, 5)).unref?.() }
  const run = async (): Promise<void> => {
    if (!started) return
    if (await createSupplierImportProcessor(storeId).run(jobId) !== null) return
    const job = await new SequelizeSupplierImportRepository(storeId).getJob(jobId)

    if (job?.status === 'QUEUED' || job?.status === 'PROCESSING') retryLater(0)
  }
  const next = (chains.get(storeId) ?? Promise.resolve()).then(run).catch(error => {
    // Un fallo pasajero de la base (p. ej. bloqueada) no deja el trabajo en cola hasta el próximo arranque.
    LogDanger(`[supplier-import] job ${jobId} of store ${storeId}: ${text(error)}`)
    if (errors + 1 < MAX_ERRORS) retryLater(errors + 1)
  })

  chains.set(storeId, next)
  void next.then(() => { if (chains.get(storeId) === next) chains.delete(storeId) })
}

/** Al arrancar: retoma los trabajos QUEUED o PROCESSING de cada comercio (los abandonados, cuando vence su latido). */
export function startSupplierImportProcessor (): () => void {
  started = true
  void (async () => {
    try {
      const stores = await models.Store.schema(MigrationFolder.Public).findAll({ attributes: ['idStore'], raw: true }) as unknown as Array<{ idStore?: string | null }>

      for (const { idStore } of stores) {
        if (!idStore) continue
        try {
          for (const jobId of await new SequelizeSupplierImportRepository(idStore).pendingJobs()) enqueueSupplierImport(idStore, jobId)
        } catch {
          // Comercio sin las tablas de importación (tenant sin migrar): nada que retomar.
        }
      }
    } catch (error) { LogDanger(`[supplier-import] could not resume pending jobs: ${text(error)}`) }
  })()

  return () => { started = false }
}
