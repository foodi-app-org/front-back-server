import type { DomainEvent, DomainSubscriber } from '@shared/domain/EventBus'
import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { eventBus } from '@shared/infrastructure/event-bus'
import { LogDanger } from '@shared/utils/logger.utils'
import type { PubSub } from 'graphql-subscriptions'

import { type ProcessorOptions,ProductImportProcessor } from '../../application/product-import.processor'
import type { ImportJobRecord } from '../../application/product-import.service'
import { SequelizeProductImportRepository } from '../repositories/sequelize-product-import.repository'
import { SequelizeImportWriter } from './sequelize-import-writer'

export const PRODUCT_IMPORT_PROGRESS_EVENT = 'product-import.progress'
export const productImportTopic = (storeId: string): string => `product-import.progress:${storeId}`

export interface ProductImportProgressPayload {
  storeId: string
  jobId: string
  status: string
  totalRows: number
  processedRows: number
  failedRows: number
}
interface ProductImportProgressEvent extends DomainEvent<ProductImportProgressPayload> {
  readonly name: typeof PRODUCT_IMPORT_PROGRESS_EVENT
}

export const progressOf = (storeId: string, job: ImportJobRecord): ProductImportProgressPayload =>
  ({ storeId, jobId: job.id, status: job.status, totalRows: job.totalRows, processedRows: job.processedRows, failedRows: job.failedRows })

/** El progreso ya está confirmado en la base: un aviso que falle no puede fallar el procesamiento. */
function publishProgress (storeId: string, job: ImportJobRecord): void {
  try {
    eventBus.publish({ name: PRODUCT_IMPORT_PROGRESS_EVENT, occurredOn: new Date(), payload: progressOf(storeId, job) } as ProductImportProgressEvent)
  } catch (error) {
    LogDanger(`[product-import] progress notice failed for store ${storeId}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export function productImportProgressSubscriber (pubsub: PubSub): DomainSubscriber<ProductImportProgressEvent> {
  return {
    eventName: PRODUCT_IMPORT_PROGRESS_EVENT,
    options: { type: 'light', concurrency: 1, retry: 0 },
    handler: async event => { if (event.payload) await pubsub.publish(productImportTopic(event.payload.storeId), event.payload) }
  }
}

/** Procesador del comercio con sus adaptadores reales; publica el progreso tras cada lote y al terminar. */
export const createProductImportProcessor = (storeId: string, options: ProcessorOptions = {}): ProductImportProcessor =>
  new ProductImportProcessor(new SequelizeProductImportRepository(storeId), new SequelizeImportWriter(storeId), {
    onProgress: job => { publishProgress(storeId, job) }, log: message => { LogDanger(message) }, ...options
  })

const RETRY_MS = 10_000
let started = false
/** Un trabajo a la vez por comercio: cada comercio encadena los suyos. */
const chains = new Map<string, Promise<void>>()

/**
 * Encola un trabajo confirmado. Sin procesador iniciado (pruebas, scripts) no hace nada: el trabajo queda en cola y
 * se toma al arrancar. Si otro proceso lo tiene o el comercio está ocupado, se reintenta más tarde.
 */
export function enqueueProductImport (storeId: string, jobId: string): void {
  if (!started) return
  const run = async (): Promise<void> => {
    if (!started) return
    const result = await createProductImportProcessor(storeId).run(jobId)

    if (result !== null) return
    const job = await new SequelizeProductImportRepository(storeId).getJob(jobId)

    if (job && (job.status === 'QUEUED' || job.status === 'PROCESSING')) setTimeout(() => { enqueueProductImport(storeId, jobId) }, RETRY_MS).unref?.()
  }
  const next = (chains.get(storeId) ?? Promise.resolve()).then(run).catch(error => {
    LogDanger(`[product-import] job ${jobId} of store ${storeId}: ${error instanceof Error ? error.message : String(error)}`)
  })

  chains.set(storeId, next)
}

/** Al arrancar: retoma los trabajos QUEUED o PROCESSING de cada comercio (los abandonados, cuando vence su latido). */
export function startProductImportProcessor (): () => void {
  started = true
  void (async () => {
    try {
      const stores = await models.Store.schema(MigrationFolder.Public).findAll({ attributes: ['idStore'], raw: true }) as unknown as Array<{ idStore?: string | null }>

      for (const store of stores) {
        if (!store.idStore) continue
        try {
          for (const jobId of await new SequelizeProductImportRepository(store.idStore).pendingJobs()) enqueueProductImport(store.idStore, jobId)
        } catch {
          // Comercio sin las tablas de importación (tenant sin migrar): nada que retomar.
        }
      }
    } catch (error) {
      LogDanger(`[product-import] could not resume pending jobs: ${error instanceof Error ? error.message : String(error)}`)
    }
  })()

  return () => { started = false }
}
