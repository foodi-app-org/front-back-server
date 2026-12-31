import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { canManageStoreSettings } from '@shared/infrastructure/authorization/authorize'
import { MUTATION_POLICIES, type OperationPolicy } from '@shared/infrastructure/authorization/operation-policies'
import { hasPermission } from '@shared/infrastructure/authorization/permission-catalog'
import type { GraphQLContext } from '@shared/types/context'

import { failedRowsCsv, reportCsv } from '../../../application/import-report'
import { buildTemplate, templateCsv } from '../../../application/import-template'
import type {
 BulkPatch, ImportActor, ImportJobRecord, ImportRowRecord, RowFilter, RowPatch
} from '../../../application/product-import.service'
import { currentTaxOptions } from '../../../domain/normalize-row'
import {
 type ImportCapabilities, type ImportDocument, importFail, ProductImportError, type RawRow
} from '../../../domain/product-import'
import { writeTemplateXlsx } from '../../../infrastructure/template/xlsx-template.writer'
import { productImports } from '../../../main/factories/product-import.factory'

/** Errores de negocio → payload con código; el resto sube como error del servidor. */
export async function productImportGuard<T extends object> (empty: T, run: () => Promise<T>): Promise<T & { success: boolean, message: string | null, code: string | null }> {
  try {
    return { success: true, message: null, code: null, ...(await run()) }
  } catch (error) {
    if (error instanceof ProductImportError) return { ...empty, success: false, message: error.message, code: error.code }
    throw error
  }
}

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString())
const jobView = (job: ImportJobRecord, supplierNames: ReadonlyMap<string, string>) => ({
  id: job.id,
  status: job.status,
  fileName: job.fileName,
  totalRows: job.totalRows,
  processedRows: job.processedRows,
  failedRows: job.failedRows,
  createdBy: job.createdBy,
  createdByName: job.createdByName,
  createdAt: job.createdAt.toISOString(),
  confirmedAt: iso(job.confirmedAt),
  finishedAt: iso(job.finishedAt),
  summary: job.summary,
  documents: job.documents.map(document => ({ ...document, supplierName: supplierNames.get(document.supplierId) ?? null })),
  report: job.report,
  error: job.error
})

type JobView = ReturnType<typeof jobView>

const rowView = (record: ImportRowRecord) => ({
  id: record.id,
  rowNumber: record.rowNumber,
  ...record.row,
  ...record.evaluation,
  purchaseDestination: record.decisions.purchaseDestination ?? null,
  productId: record.productId,
  error: record.error
})

type RowView = ReturnType<typeof rowView>

const noJob = { job: null as JobView | null }
const noFile = { fileName: null as string | null, mimeType: null as string | null, contentBase64: null as string | null }
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** Todo sale del comercio de la sesión: un trabajo de otro comercio no existe. */
function session (context: GraphQLContext) {
  const { storeId, id } = sessionActor(context)
  const capabilities = capabilitiesOf(context, storeId)
  const user = context.User as { name?: unknown, username?: unknown } | null | undefined
  const name = [user?.name, user?.username].find((value): value is string => typeof value === 'string' && value.trim() !== '') ?? null
  const actor: ImportActor = { id, name: name === null ? null : name.trim().slice(0, 150), canManageTax: canManageStoreSettings(context) }

  return { actor, capabilities, service: productImports(storeId) }
}

const withJob = async (context: GraphQLContext, run: (scope: ReturnType<typeof session>) => Promise<ImportJobRecord>) =>
  await productImportGuard(noJob, async () => {
    const scope = session(context)
    const job = await run(scope)

    return { job: jobView(job, await scope.service.supplierNames(job)) }
  })
const CSV_MIME = 'text/csv; charset=utf-8'
const csvFile = (fileName: string, content: string) => ({ fileName, mimeType: CSV_MIME, contentBase64: Buffer.from(content, 'utf8').toString('base64') })

/**
 * Capacidades efectivas del actor para lo que el trabajo va a hacer: las MISMAS políticas de las operaciones
 * equivalentes (crear/editar producto, alta de categoría, vínculo con proveedor, apertura valorada, compra directa
 * y ajuste de existencias). Sin membresía resuelta en el comercio de la sesión, ninguna.
 */
function capabilitiesOf (context: GraphQLContext, storeId: string): ImportCapabilities {
  const access = context.access && context.access.idStore === storeId ? context.access : null
  const allowed = (policy: OperationPolicy | undefined): boolean =>
    access !== null && policy?.kind === 'permission' && policy.anyOf.some(([view, action]) => hasPermission(access.permissions, view, action))

  return {
    createProducts: allowed(MUTATION_POLICIES.updateProductFoods),
    updateProducts: allowed(MUTATION_POLICIES.editProductFoods),
    // `updatedProducts` es la mutación de alta de categorías de producto.
    createCategories: allowed(MUTATION_POLICIES.updatedProducts),
    linkSuppliers: allowed(MUTATION_POLICIES.upsertSupplierProduct),
    openInventory: allowed(MUTATION_POLICIES.openInventoryValuation),
    registerPurchases: allowed(MUTATION_POLICIES.registerDirectPurchase),
    adjustInventory: allowed(MUTATION_POLICIES.adjustInventoryStock),
    // Mismo criterio que `adjustInventoryStock` para bajar de lo comprometido en mesas abiertas.
    approveInventory: access !== null && (access.isOwner || hasPermission(access.permissions, 'inventory', 'approve')),
    manageTax: canManageStoreSettings(context)
  }
}

export const productImportsResolvers = {
  Query: {
    productImportTemplate: async (_: unknown, args: { format: 'XLSX' | 'CSV' }, context: GraphQLContext) =>
      await productImportGuard(noFile, async () => {
        const workbook = buildTemplate(await session(context).service.templateData(), currentTaxOptions(new Date()))

        return args.format === 'CSV'
          ? { fileName: 'plantilla-productos.csv', mimeType: 'text/csv; charset=utf-8', contentBase64: Buffer.from(templateCsv(workbook), 'utf8').toString('base64') }
          : { fileName: 'plantilla-productos.xlsx', mimeType: XLSX_MIME, contentBase64: writeTemplateXlsx(workbook).toString('base64') }
      }),
    productImport: async (_: unknown, args: { id: string }, context: GraphQLContext) =>
      await withJob(context, async ({ service }) => await service.get(args.id)),
    productImportRows: async (_: unknown, args: { jobId: string, filter?: RowFilter | null, limit?: number | null, offset?: number | null }, context: GraphQLContext) =>
      await productImportGuard({ items: [] as RowView[], total: 0 }, async () => {
        const page = await session(context).service.rows(args.jobId, args.filter, args.limit, args.offset)

        return { items: page.items.map(rowView), total: page.total }
      }),
    productImports: async (_: unknown, args: { limit?: number | null, offset?: number | null }, context: GraphQLContext) =>
      await productImportGuard({ items: [] as JobView[], total: 0 }, async () => {
        const page = await session(context).service.history(args.limit, args.offset)

        return { items: page.items.map(job => jobView(job, new Map())), total: page.total }
      }),
    productImportFailedRows: async (_: unknown, args: { jobId: string }, context: GraphQLContext) =>
      await productImportGuard(noFile, async () => {
        const { service } = session(context)

        return csvFile('importacion-filas-fallidas.csv', failedRowsCsv(await service.allRows(args.jobId, { state: 'FAILED' })))
      }),
    productImportReportFile: async (_: unknown, args: { jobId: string }, context: GraphQLContext) =>
      await productImportGuard(noFile, async () => {
        const { service } = session(context)
        const job = await service.get(args.jobId)

        return csvFile('importacion-reporte.csv', reportCsv(job, job.report, await service.allRows(args.jobId)))
      })
  },
  Mutation: {
    createProductImport: async (_: unknown, args: { idempotencyKey: string, fileName: string }, context: GraphQLContext) =>
      await withJob(context, async ({ service, actor }) => await service.create(actor, args)),
    appendProductImportRows: async (_: unknown, args: { jobId: string, rows: Array<Partial<RawRow> & { rowNumber: number }> }, context: GraphQLContext) =>
      await withJob(context, async ({ service }) => await service.append(args.jobId, args.rows)),
    validateProductImport: async (_: unknown, args: { jobId: string }, context: GraphQLContext) =>
      await withJob(context, async ({ service, actor }) => await service.validate(args.jobId, actor)),
    updateProductImportRows: async (_: unknown, args: { jobId: string, patches: RowPatch[] }, context: GraphQLContext) =>
      await withJob(context, async ({ service, actor }) => await service.updateRows(args.jobId, args.patches, actor)),
    bulkUpdateProductImportRows: async (_: unknown, args: { jobId: string, patch: BulkPatch }, context: GraphQLContext) =>
      await withJob(context, async ({ service, actor }) => await service.bulkUpdate(args.jobId, args.patch, actor)),
    setProductImportDocuments: async (_: unknown, args: { jobId: string, documents: ImportDocument[] }, context: GraphQLContext) =>
      await withJob(context, async ({ service, actor }) => await service.setDocuments(args.jobId, args.documents, actor)),
    discardProductImport: async (_: unknown, args: { jobId: string }, context: GraphQLContext) =>
      await withJob(context, async ({ service }) => await service.discard(args.jobId)),
    setProductImportTargetMargin: async (_: unknown, args: { percent?: string | null }, context: GraphQLContext) =>
      await productImportGuard(noJob, async () => {
        const { service, actor } = session(context)

        await service.setTargetMargin(args.percent, actor)

        return noJob
      }),
    confirmProductImport: async (_: unknown, args: { jobId: string, onlyValid?: boolean | null }, context: GraphQLContext) =>
      await withJob(context, async ({ service, actor, capabilities }) => await service.confirm(args.jobId, args.onlyValid === true, actor, capabilities)),
    cancelProductImport: async (_: unknown, args: { jobId: string }, context: GraphQLContext) =>
      await withJob(context, async ({ service }) => await service.cancel(args.jobId)),
    retryProductImport: async (_: unknown, args: { jobId: string }, context: GraphQLContext) =>
      await withJob(context, async ({ service, actor, capabilities }) => await service.retry(args.jobId, actor, capabilities))
  },
  Subscription: {
    productImportProgress: {
      // El progreso se sirve por el esquema de WebSocket (ws-schema: `productImportProgress`), no por HTTP.
      subscribe: (): never => importFail('PRODUCT_IMPORT_SUBSCRIPTION_TRANSPORT', 'El progreso de la importación se recibe por la conexión en tiempo real')
    }
  }
}
