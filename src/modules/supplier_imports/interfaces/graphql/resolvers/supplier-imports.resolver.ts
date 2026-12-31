import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { nitCheckDigit } from '@modules/third_parties/domain/third-party'
import { MUTATION_POLICIES, type OperationPolicy } from '@shared/infrastructure/authorization/operation-policies'
import { hasPermission } from '@shared/infrastructure/authorization/permission-catalog'
import type { GraphQLContext } from '@shared/types/context'

import {
 failedRowsCsv, reportCsv, templateCsv
} from '../../../application/import-files'
import type {
 ImportActor, ImportJobRecord, ImportRowRecord, RowChange, RowFilter, RowPatch
} from '../../../application/supplier-import.service'
import {
 type ImportCapabilities, importFail, type RawRow, SupplierImportError
} from '../../../domain/supplier-import'
import { writeTemplateXlsx } from '../../../infrastructure/template/xlsx-template.writer'
import { supplierImports } from '../../../main/factories/supplier-import.factory'

type Envelope = { success: boolean, message: string | null, code: string | null }
/** Errores de negocio → payload con código; el resto sube como error del servidor. */
async function guard<T extends object> (empty: T, run: () => Promise<T>): Promise<T & Envelope> {
  try {
    return { success: true, message: null, code: null, ...(await run()) }
  } catch (error) {
    if (error instanceof SupplierImportError) return { ...empty, success: false, message: error.message, code: error.code }
    throw error
  }
}

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString())
const jobView = (job: ImportJobRecord) => ({
  id: job.id, status: job.status, fileName: job.fileName, totalRows: job.totalRows, processedRows: job.processedRows, failedRows: job.failedRows, createdByName: job.createdByName,
  createdAt: job.createdAt.toISOString(), confirmedAt: iso(job.confirmedAt), finishedAt: iso(job.finishedAt), summary: job.summary, report: job.report, error: job.error
})
const documentOf = ({ docType, docNumber }: ImportRowRecord['evaluation']['values']): string | null => {
  if (!docNumber) return null
  const dv = docType === 'NIT' && /^\d{1,15}$/.test(docNumber) ? `-${nitCheckDigit(docNumber)}` : ''

  return `${docType ? `${docType} ` : ''}${docNumber}${dv}`
}
const rowView = ({ id, rowNumber, raw, evaluation, thirdPartyId, error }: ImportRowRecord) => ({
  id, rowNumber, cells: raw, kind: evaluation.kind, state: evaluation.state, action: evaluation.action, document: documentOf(evaluation.values), personKind: evaluation.values.kind ?? null, match: evaluation.match,
  changes: evaluation.changes, issues: evaluation.issues, municipalityLabel: evaluation.municipalityLabel, municipalityPending: evaluation.municipalityPending, municipalityOptions: evaluation.municipalityOptions, thirdPartyId, error
})

/** Las MISMAS políticas de las operaciones del formulario. Sin membresía resuelta en el comercio de la sesión, ninguna. */
function capabilitiesOf (context: GraphQLContext, storeId: string): ImportCapabilities {
  const access = context.access && context.access.idStore === storeId ? context.access : null
  const allowed = (policy: OperationPolicy | undefined): boolean =>
    access !== null && policy?.kind === 'permission' && policy.anyOf.some(([view, action]) => hasPermission(access.permissions, view, action))

  return { createSuppliers: allowed(MUTATION_POLICIES.createThirdParty), updateSuppliers: allowed(MUTATION_POLICIES.updateThirdParty) }
}

/** Todo sale del comercio de la sesión: un trabajo de otro comercio no existe. */
function session (context: GraphQLContext) {
  const { storeId, id } = sessionActor(context)
  const user = context.User as { name?: unknown, username?: unknown } | null | undefined
  const name = [user?.name, user?.username].find((value): value is string => typeof value === 'string' && value.trim() !== '')?.trim().slice(0, 150) ?? null
  const actor: ImportActor = { id, name }

  return { actor, capabilities: capabilitiesOf(context, storeId), service: supplierImports(storeId) }
}

const noJob = { job: null as ReturnType<typeof jobView> | null }
const withJob = async (context: GraphQLContext, run: (scope: ReturnType<typeof session>) => Promise<ImportJobRecord>) =>
  await guard(noJob, async () => ({ job: jobView(await run(session(context))) }))
const noFile = { fileName: null as string | null, mimeType: null as string | null, contentBase64: null as string | null }
const csvFile = (fileName: string, content: string) => ({ fileName, mimeType: 'text/csv; charset=utf-8', contentBase64: Buffer.from(content, 'utf8').toString('base64') })

export const supplierImportsResolvers = {
  Query: {
    supplierImportTemplate: async (_: unknown, args: { format: 'XLSX' | 'CSV' }, context: GraphQLContext) => await guard(noFile, async () => {
      const { service } = session(context)

      return args.format === 'CSV'
        ? csvFile('plantilla-proveedores.csv', templateCsv())
        : { fileName: 'plantilla-proveedores.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', contentBase64: writeTemplateXlsx(await service.places()).toString('base64') }
    }),
    supplierImport: async (_: unknown, args: { id: string }, context: GraphQLContext) => await withJob(context, async ({ service }) => await service.get(args.id)),
    supplierImportRows: async (_: unknown, args: { jobId: string, filter?: RowFilter | null, limit?: number | null, offset?: number | null }, context: GraphQLContext) =>
      await guard({ items: [] as Array<ReturnType<typeof rowView>>, total: 0 }, async () => {
        const page = await session(context).service.rows(args.jobId, args.filter, args.limit, args.offset)

        return { items: page.items.map(rowView), total: page.total }
      }),
    supplierImports: async (_: unknown, args: { limit?: number | null, offset?: number | null }, context: GraphQLContext) =>
      await guard({ items: [] as Array<ReturnType<typeof jobView>>, total: 0 }, async () => {
        const page = await session(context).service.history(args.limit, args.offset)

        return { items: page.items.map(jobView), total: page.total }
      }),
    supplierImportFailedRows: async (_: unknown, args: { jobId: string }, context: GraphQLContext) =>
      await guard(noFile, async () => csvFile('proveedores-con-error.csv', failedRowsCsv(await session(context).service.allRows(args.jobId, { state: 'FAILED' })))),
    supplierImportReportFile: async (_: unknown, args: { jobId: string }, context: GraphQLContext) => await guard(noFile, async () => {
      const { service } = session(context)

      return csvFile('reporte-proveedores.csv', reportCsv(await service.get(args.jobId), await service.allRows(args.jobId)))
    })
  },
  Mutation: {
    createSupplierImport: async (_: unknown, args: { idempotencyKey: string, fileName: string }, context: GraphQLContext) =>
      await withJob(context, async ({ service, actor }) => await service.create(actor, args)),
    appendSupplierImportRows: async (_: unknown, args: { jobId: string, rows: Array<Partial<RawRow> & { rowNumber: number }> }, context: GraphQLContext) =>
      await withJob(context, async ({ service }) => await service.append(args.jobId, args.rows)),
    validateSupplierImport: async (_: unknown, args: { jobId: string }, context: GraphQLContext) => await withJob(context, async ({ service }) => await service.validate(args.jobId)),
    updateSupplierImportRows: async (_: unknown, args: { jobId: string, patches: RowPatch[] }, context: GraphQLContext) =>
      await withJob(context, async ({ service }) => await service.updateRows(args.jobId, args.patches)),
    bulkUpdateSupplierImportRows: async (_: unknown, args: { jobId: string, filter: RowFilter, change: RowChange }, context: GraphQLContext) =>
      await withJob(context, async ({ service }) => await service.bulkUpdate(args.jobId, args.filter, args.change)),
    discardSupplierImport: async (_: unknown, args: { jobId: string }, context: GraphQLContext) => await withJob(context, async ({ service }) => await service.discard(args.jobId)),
    confirmSupplierImport: async (_: unknown, args: { jobId: string, onlyValid?: boolean | null }, context: GraphQLContext) =>
      await withJob(context, async ({ service, actor, capabilities }) => await service.confirm(args.jobId, args.onlyValid === true, actor, capabilities)),
    cancelSupplierImport: async (_: unknown, args: { jobId: string }, context: GraphQLContext) => await withJob(context, async ({ service }) => await service.cancel(args.jobId)),
    retrySupplierImport: async (_: unknown, args: { jobId: string }, context: GraphQLContext) =>
      await withJob(context, async ({ service, actor, capabilities }) => await service.retry(args.jobId, actor, capabilities))
  },
  Subscription: {
    supplierImportProgress: {
      // El avance se sirve por el esquema de WebSocket (ws-schema), no por HTTP.
      subscribe: (): never => importFail('SUPPLIER_IMPORT_SUBSCRIPTION_TRANSPORT', 'El avance de la importación se recibe por la conexión en tiempo real')
    }
  }
}
