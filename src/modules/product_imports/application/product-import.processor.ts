import { createHash } from 'node:crypto'

import type { SupplyType } from '@modules/products/domain/supply-type'

import { parseSupplyType } from '../domain/normalize-row'
import {
  foldName, type ImportDocument, type ImportField, type ImportJobContext, type JobStatus, PROCESS_BATCH, ProductImportError, type RowResult, type RowState
} from '../domain/product-import'
import { buildImportReport, type ImportReport } from './import-report'
import type {
 ImportJobRecord, ImportRowRecord, RowSelection
} from './product-import.service'
import { purchaseLineOf } from './purchase-lines'

export interface RowMark {
  id: string
  state: RowState
  error?: string | null
  productId?: string | null
  result?: RowResult | null
  /** Cuenta un intento de procesamiento. */
  attempt?: boolean
}

/** Estado del trabajo y de sus filas durante el procesamiento. */
export interface ProcessingStore {
  /** Toma atómica: QUEUED → PROCESSING, o un PROCESSING abandonado (sin latido en `leaseMs`). null = no se pudo tomar. */
  claim: (jobId: string, leaseMs: number) => Promise<ImportJobRecord | null>
  getJob: (jobId: string) => Promise<ImportJobRecord | null>
  rowsAfter: (jobId: string, afterRowNumber: number, limit: number, selection?: RowSelection) => Promise<ImportRowRecord[]>
  markRows: (jobId: string, marks: readonly RowMark[]) => Promise<void>
  /** Recuenta filas terminadas y fallidas y renueva el latido. */
  progress: (jobId: string) => Promise<ImportJobRecord>
  finish: (jobId: string, patch: { status: JobStatus, report: ImportReport, error: string | null }) => Promise<ImportJobRecord>
}

export interface NewProduct {
  id: string
  name: string
  barcode: string | null
  sku: string | null
  categoryId: string | null
  /** Decimal canónico o null (sin precio). */
  salePrice: string | null
  taxCode: string | null
  supplyType: SupplyType | null
}
export interface ProductFields {
  name?: string
  salePrice?: string
  categoryId?: string
  taxCode?: string
  barcode?: string
}
export interface SettleInput {
  jobId: string
  row: ImportRowRecord
  productId: string
  result: RowResult
  /** Entrada valorada: `quantity` unidades (ADD) o hasta completar `quantity` (SET). */
  opening: { mode: 'ADD' | 'SET', quantity: number, unitCost: string } | null
  /** Baja de existencias hasta `target`, con motivo. */
  adjust: { target: number, reason: string } | null
  actor: { id: string, canApprove: boolean }
}
export interface PurchaseInput {
  jobId: string
  /** Clave de idempotencia derivada del trabajo y la factura. */
  key: string
  document: ImportDocument
  /** Mismos campos que la compra directa manual (D-01): base, impuesto declarado por línea y destinación. */
  lines: Array<{ productId: string, qty: number, unitPrice: string, taxCode: string | null, taxAmount: string | null, destination: string | null }>
  actorId: string
}
export interface PurchaseOutcome {
  invoiceId: string
  /** Costo de cada línea en el inventario (base + IVA no recuperable), en centavos y en el orden recibido. */
  lineCostsMinor: string[]
  stockMovements: number
  journalEntries: number
}

/**
 * Escrituras del catálogo con los casos de uso existentes. Cada método es idempotente por sí mismo
 * (categoría por nombre, producto por id determinista, vínculo «ya existe = ok», compra por clave) y `settle`
 * es UNA transacción: movimiento de existencias valorado + asiento + fila DONE, o nada.
 */
export interface ImportWriter {
  ensureCategory: (name: string, actorId: string) => Promise<{ id: string, created: boolean }>
  ensureProduct: (product: NewProduct, actorId: string) => Promise<{ created: boolean }>
  updateProduct: (productId: string, fields: ProductFields, actor: { id: string, canEditTax: boolean }) => Promise<void>
  linkSupplier: (supplierId: string, productId: string, supplierSku: string | null) => Promise<boolean>
  settle: (input: SettleInput) => Promise<RowResult>
  purchase: (input: PurchaseInput) => Promise<PurchaseOutcome>
  /** Publica la disponibilidad de inventario pendiente (tras el commit). */
  flush: () => void
}

export interface ProcessorOptions {
  /** Tiempo sin latido tras el cual un trabajo PROCESSING se considera abandonado. */
  leaseMs?: number
  batch?: number
  /** Cede el turno entre unidades de negocio (ventas y otras escrituras pasan entre transacciones). */
  pause?: () => Promise<void>
  onProgress?: (job: ImportJobRecord) => void
  /** Solo pruebas: simula la caída del proceso antes de la siguiente unidad. */
  crashBefore?: (unitsDone: number) => boolean
  log?: (message: string) => void
}

export const DEFAULT_LEASE_MS = 30_000

/** Id determinista del producto de una fila: reanudar o reintentar nunca crea un segundo producto. */
export function productIdOf (operationKey: string): string {
  const hex = createHash('sha256').update(`product-import:${operationKey}`).digest('hex')

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/** Clave de idempotencia de la compra de una factura del trabajo (≤ 90 caracteres). */
export const purchaseKeyOf = (jobId: string, documentKey: string): string =>
  `imp-${jobId}-doc-${createHash('sha256').update(documentKey).digest('hex').slice(0, 16)}`

const emptyResult = (): RowResult => ({
  created: false, updated: false, categoryCreated: false, supplierLinked: false, unitsIn: 0, inventoryValueMinor: '0', stockMovements: 0, journalEntries: 0, purchaseDocument: null
})

/** Motivo para el comerciante. Los errores de negocio ya traen su mensaje; lo inesperado no expone detalles internos. */
export function failureMessage (error: unknown): string {
  const known = error as { code?: unknown, message?: unknown, name?: unknown } | null
  const code = typeof known?.code === 'string' ? known.code : ''
  const message = typeof known?.message === 'string' ? known.message : ''

  if (code.startsWith('ACCOUNTING_')) return `Pendiente de configuración contable: ${message}. No se movió el inventario de esta fila.`
  if (known?.name === 'SequelizeUniqueConstraintError') return 'Ya existe un producto con ese código de barras o esa referencia.'
  if (code !== '' && message !== '') return message

  return 'No se pudo procesar la fila por un error inesperado. Inténtalo de nuevo.'
}

class Crash extends Error {}

/**
 * Procesa un trabajo confirmado: una fila (unidad de negocio) a la vez, en lotes cortos. Cada fila termina DONE o
 * FAILED; una fila DONE no se reprocesa. Las compras se registran al final, UNA por factura con todas sus líneas.
 *
 * Límite documentado: el producto se crea con su caso de uso (transacción propia) antes del movimiento de
 * existencias. Si el movimiento falla, el producto queda creado SIN existencias y la fila FAILED; el reintento
 * reutiliza ese producto (id determinista) y completa el movimiento.
 */
export class ProductImportProcessor {
  private readonly categories = new Map<string, string>()

  private units = 0

  constructor (private readonly store: ProcessingStore, private readonly writer: ImportWriter, private readonly options: ProcessorOptions = {}) {}

  /** null si otro procesador tiene el trabajo o no está en cola. */
  async run (jobId: string): Promise<ImportJobRecord | null> {
    const job = await this.store.claim(jobId, this.options.leaseMs ?? DEFAULT_LEASE_MS)

    if (!job) return null
    try {
      if (!job.context) throw new ProductImportError('PRODUCT_IMPORT_CONTEXT_MISSING', 'El trabajo no tiene datos de confirmación')
      if (await this.catalogPhase(job, job.context)) await this.purchasePhase(job, job.context)

      return await this.finalize(jobId, null)
    } catch (error) {
      if (error instanceof Crash) return await this.store.getJob(jobId)
      this.options.log?.(`[product-import] job ${jobId}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)

      return await this.finalize(jobId, 'La importación se detuvo por un error inesperado. Lo ya procesado quedó registrado; puedes reintentar las filas pendientes.')
    } finally {
      this.writer.flush()
    }
  }

  private async active (jobId: string): Promise<boolean> {
    if (this.options.crashBefore?.(this.units)) throw new Crash()

    return (await this.store.getJob(jobId))?.status === 'PROCESSING'
  }

  /** Categoría, producto, campos, vínculo y movimiento propio de cada fila. false = el trabajo se canceló. */
  private async catalogPhase (job: ImportJobRecord, context: ImportJobContext): Promise<boolean> {
    const batch = this.options.batch ?? PROCESS_BATCH
    let after = 0

    for (;;) {
      const rows = await this.store.rowsAfter(job.id, after, batch, { states: ['READY', 'PROCESSING'] })

      if (rows.length === 0) return true
      after = rows[rows.length - 1].rowNumber
      for (const row of rows) {
        // Una fila de compra que ya creó su producto solo espera la factura.
        if (row.evaluation.state === 'PROCESSING' && row.evaluation.stockMode === 'PURCHASE' && row.result !== null) continue
        if (!await this.active(job.id)) return false
        await this.unit(job, context, row)
        this.units += 1
        await (this.options.pause?.() ?? new Promise<void>(resolve => { setImmediate(resolve) }))
      }
      this.writer.flush()
      this.options.onProgress?.(await this.store.progress(job.id))
    }
  }

  private async unit (job: ImportJobRecord, context: ImportJobContext, row: ImportRowRecord): Promise<void> {
    const { evaluation } = row
    const result = { ...emptyResult(), ...(row.result ?? {}) }
    let productId: string | null = row.productId

    try {
      let categoryId = evaluation.categoryId

      if (evaluation.createCategory && row.row.category !== null) {
        const key = foldName(row.row.category)
        let known = this.categories.get(key)

        if (known === undefined) {
          const ensured = await this.writer.ensureCategory(row.row.category, context.actorId)

          known = ensured.id
          this.categories.set(key, known)
          result.categoryCreated = result.categoryCreated || ensured.created
        }
        categoryId = known
      }

      if (evaluation.action === 'CREATE') {
        if (row.row.name === null) throw new ProductImportError('PRODUCT_IMPORT_ROW_INVALID', 'Falta el nombre del producto.')
        const id = productId ?? productIdOf(row.operationKey)

        await this.writer.ensureProduct({ id, name: row.row.name, barcode: row.row.barcode, sku: row.row.sku, categoryId, salePrice: row.row.salePrice, taxCode: row.row.taxCode,
          // Sin tipo en el archivo, una fila que entra con factura de compra es un producto comprado.
          supplyType: parseSupplyType(row.raw.supplyType) ?? (evaluation.stockMode === 'PURCHASE' ? 'PURCHASED' : null) }, context.actorId)
        productId = id
        result.created = true
      } else {
        productId = evaluation.matchProductId
        if (productId === null) throw new ProductImportError('PRODUCT_IMPORT_ROW_INVALID', 'La fila no tiene un producto del catálogo para actualizar.')
        const fields = this.fields(row, evaluation.updateFields, categoryId)

        if (fields !== null) {
          await this.writer.updateProduct(productId, fields, { id: context.actorId, canEditTax: context.capabilities.manageTax })
          result.updated = true
        }
      }
      if (evaluation.linkSupplier && evaluation.supplierId !== null) {
        result.supplierLinked = await this.writer.linkSupplier(evaluation.supplierId, productId, row.row.supplierSku) || result.supplierLinked
      }

      if (evaluation.stockMode === 'PURCHASE') {
        // La mercancía entra con la factura completa, al final: la fila queda en espera con su producto listo.
        await this.store.markRows(job.id, [{ id: row.id, state: 'PROCESSING', productId, result }])

        return
      }
      const quantity = row.row.quantity

      await this.writer.settle({
        jobId: job.id,
        row,
        productId,
        result,
        opening: evaluation.stockMode === 'OPENING' && quantity !== null && row.row.unitCost !== null
          ? { mode: evaluation.quantityMode, quantity, unitCost: row.row.unitCost }
          : null,
        adjust: evaluation.stockMode === 'ADJUST' && quantity !== null ? { target: quantity, reason: evaluation.adjustReason ?? '' } : null,
        actor: { id: context.actorId, canApprove: context.capabilities.approveInventory }
      })
    } catch (error) {
      // El producto que ya se creó se conserva en la fila: el reintento lo reutiliza.
      await this.store.markRows(job.id, [{ id: row.id, state: 'FAILED', error: failureMessage(error), productId, result, attempt: true }])
    }
  }

  private fields (row: ImportRowRecord, updateFields: readonly ImportField[], categoryId: string | null): ProductFields | null {
    const fields: ProductFields = {}

    if (updateFields.includes('NAME') && row.row.name !== null) fields.name = row.row.name
    if (updateFields.includes('SALE_PRICE') && row.row.salePrice !== null) fields.salePrice = row.row.salePrice
    if (updateFields.includes('CATEGORY') && categoryId !== null) fields.categoryId = categoryId
    if (updateFields.includes('TAX') && row.row.taxCode !== null) fields.taxCode = row.row.taxCode
    if (updateFields.includes('BARCODE') && row.row.barcode !== null) fields.barcode = row.row.barcode

    return Object.keys(fields).length > 0 ? fields : null
  }

  /** Una compra por factura con todas sus líneas; si una fila de la factura falló, la factura completa no se registra. */
  private async purchasePhase (job: ImportJobRecord, context: ImportJobContext): Promise<void> {
    const waiting = await this.all(job.id, { states: ['PROCESSING'], stockMode: 'PURCHASE' })

    if (waiting.length === 0) return
    const broken = new Set((await this.all(job.id, { states: ['FAILED'], stockMode: 'PURCHASE' })).map(row => row.evaluation.documentKey))
    const documents = new Map(job.documents.map(document => [document.key, document]))
    const groups = new Map<string, ImportRowRecord[]>()

    for (const row of waiting) {
      const key = row.evaluation.documentKey ?? ''

      groups.set(key, [...(groups.get(key) ?? []), row])
    }
    for (const [documentKey, rows] of groups) {
      if (!await this.active(job.id)) return
      const failAll = async (error: string): Promise<void> =>
        await this.store.markRows(job.id, rows.map(row => ({ id: row.id, state: 'FAILED' as const, error, attempt: true })))
      const document = documents.get(documentKey)

      if (!document) { await failAll(`Faltan los datos de la factura «${documentKey}».`); continue }
      const label = `${document.docPrefix ?? ''}${document.docNumber}`

      if (broken.has(documentKey)) { await failAll(`La compra de la factura ${label} no se registró porque otra de sus filas falló. Corrígela y reintenta.`); continue }
      try {
        const lines = rows.map(row => {
          const productId = row.productId ?? row.evaluation.matchProductId

          if (productId === null || row.row.unitCost === null || row.evaluation.unitsIn < 1) throw new ProductImportError('PRODUCT_IMPORT_ROW_INVALID', `La fila ${row.rowNumber} no tiene producto, costo o cantidad para la compra.`)

          return { productId, qty: row.evaluation.unitsIn, ...purchaseLineOf(row.row, row.decisions, row.evaluation.unitsIn, document.issueDate) }
        })
        const outcome = await this.writer.purchase({ jobId: job.id, key: purchaseKeyOf(job.id, documentKey), document, lines, actorId: context.actorId })

        // Kardex y asientos son del documento: se anotan en su primera fila para que la suma del trabajo cuadre.
        await this.store.markRows(job.id, rows.map((row, index) => ({
          id: row.id,
          state: 'DONE' as const,
          error: null,
          productId: lines[index].productId,
          result: {
            ...emptyResult(), ...(row.result ?? {}), unitsIn: lines[index].qty, purchaseDocument: documentKey,
            inventoryValueMinor: outcome.lineCostsMinor[index],
            stockMovements: index === 0 ? outcome.stockMovements : 0, journalEntries: index === 0 ? outcome.journalEntries : 0
          }
        })))
      } catch (error) {
        await failAll(`La compra de la factura ${label} no se registró: ${failureMessage(error)}`)
      }
      this.units += 1
      this.writer.flush()
      this.options.onProgress?.(await this.store.progress(job.id))
    }
  }

  private async all (jobId: string, selection: RowSelection): Promise<ImportRowRecord[]> {
    const rows: ImportRowRecord[] = []

    for (let after = 0; ;) {
      const page = await this.store.rowsAfter(jobId, after, 500, selection)

      rows.push(...page)
      if (page.length < 500) return rows
      after = page[page.length - 1].rowNumber
    }
  }

  private async finalize (jobId: string, fatal: string | null): Promise<ImportJobRecord> {
    const job = await this.store.progress(jobId)
    const report = buildImportReport(job, await this.all(jobId, {}), new Date())
    // Un trabajo cancelado conserva su estado; el reporte dice qué alcanzó a hacerse.
    const status: JobStatus = job.status === 'CANCELLED' ? 'CANCELLED' : fatal !== null ? 'FAILED' : report.failed > 0 ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED'
    const finished = await this.store.finish(jobId, { status, report, error: fatal })

    this.options.onProgress?.(finished)

    return finished
  }
}
