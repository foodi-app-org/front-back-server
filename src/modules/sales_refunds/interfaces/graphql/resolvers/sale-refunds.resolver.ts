import { GraphQLError } from 'graphql'
import { AccountingError } from '@modules/accounting/domain/journal'
import { loadStoreTimezone } from '@modules/app_configurations/infrastructure/store-timezone.reader'
import type { Actor } from '@modules/cash_management/application/use-cases/cash-operations'
import { describeCashDbError } from '@modules/cash_management/domain/services/cash-db-diagnostics'
import { CashError } from '@modules/cash_management/domain/services/cash-money'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { authorizedCash, CASH_ACCESS_CONFIG, sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { SequelizeEmployeeModel } from '@modules/employees/infrastructure/db/sequelize/models/sequelize-employee.model'
import { dateRange } from '@modules/sales_reconciliation/application/reconciliation'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import type { GraphQLContext } from '@shared/types/context'
import { getTenantName } from '@shared/utils/tenant.utils'

import { GetRefundAccounting } from '../../../application/read-models/get-refund-accounting'
import type {
   CancelSaleRefundInput,ConfirmExternalSaleRefundInput,
RequestSaleRefundInput
} from '../../../domain/refund.entity'
import { RefundError } from '../../../domain/refund-math'
import { auditRefundKardexQuantitative } from '../../../infrastructure/repositories/refund-kardex-reconciliation'
import { getRefundSettlementLedger } from '../../../infrastructure/repositories/refund-settlement-ledger.repository'
import { SaleRefundServicesTenantFactory } from '../../../main/factories/sale-refunds.factory'

/**
 * Una devolución creada por una cancelación solo se confirma o retira desde Cancelaciones: si se hiciera aquí,
 * la operación de cancelación quedaría en PENDING_EXTERNAL con el reembolso ya resuelto (sin conciliación ni
 * nota crédito). Lectura directa de la tabla para no acoplar este módulo al de cancelaciones.
 */
async function assertNotManagedByCancellation (storeId: string, refundId: string): Promise<void> {
  const repo = new SequelizeCashRepository(storeId)
  const read = async (tx: Parameters<Parameters<typeof repo.transaction>[0]>[0]) => {
    try {
      return await tx.query<{ id: string }>(`SELECT "id" FROM ${tx.table('sale_cancellation_operations')}
        WHERE "idStore"=:store AND "refundId"=:refundId LIMIT 1`, { store: storeId, refundId })
    } catch (error) {
      // Tenant sin la tabla de cancelaciones (no migrado): no hay operación que proteger.
      if (/no such table|does not exist/i.test(error instanceof Error ? error.message : String(error))) return []
      throw error
    }
  }
  const owned = repo.read ? await repo.read(read) : await repo.transaction(read)

  if (owned.length > 0) {
    throw new RefundError('REFUND_MANAGED_BY_CANCELLATION',
      'Esta devolución pertenece a una cancelación de la venta: confírmala o retírala desde Cancelaciones.')
  }
}

type DbErrorShape = { name?: unknown; message?: unknown; fields?: unknown
  parent?: { code?: unknown; message?: unknown; constraint?: unknown; detail?: unknown; table?: unknown }
  original?: { code?: unknown; message?: unknown; constraint?: unknown; detail?: unknown; table?: unknown } } | null
/** Columnas UNIQUE de sale_refunds cuyo choque es un dato repetido (definitivo), no una carrera de la misma llave. */
const DEFINITIVE_UNIQUE_FIELDS = ['externalReference', 'confirmationKey', 'cancelKey', 'paymentId'] as const

type DefinitiveUniqueField = typeof DEFINITIVE_UNIQUE_FIELDS[number]
const strings = (...values: unknown[]): string[] => values.filter((v): v is string => typeof v === 'string')

/**
 * D6: columna UNIQUE definitiva de sale_refunds que rechazó la escritura. R1: solo si la TABLA es sale_refunds
 * (`table` del driver de PostgreSQL, constraint `sale_refunds_<col>_key` o el mensaje de SQLite `sale_refunds.<col>`);
 * otra tabla con la misma columna (p. ej. cash_movements."paymentId") o una tabla no identificable → null.
 */
export function definitiveUniqueField(error: unknown): DefinitiveUniqueField | null {
  const e = error as DbErrorShape
  const fields = e?.fields && typeof e.fields === 'object' ? (Array.isArray(e.fields) ? e.fields.map(String) : Object.keys(e.fields)) : []
  const tableIsRefunds = strings(e?.parent?.table, e?.original?.table).includes('sale_refunds')
  const named = strings(e?.message, e?.parent?.message, e?.original?.message, e?.parent?.constraint, e?.original?.constraint).join(' ')
  const detail = strings(e?.parent?.detail, e?.original?.detail).join(' ')

  return DEFINITIVE_UNIQUE_FIELDS.find(field =>
    new RegExp(`(?<![A-Za-z])sale_refunds[._]"?${field}(?![A-Za-z])`).test(named) ||
    (tableIsRefunds && (fields.includes(field) || new RegExp(`\\("?${field}"?\\)=`).test(detail)))) ?? null
}
/**
 * Conflicto transitorio de la base: UNIQUE de la llave de idempotencia (dos pedidos con la misma llave a la vez),
 * deadlock, serialización o SQLITE_BUSY. Reintentar con la MISMA llave es seguro (idempotente).
 * Un UNIQUE de dato repetido (comprobante externo, llave de confirmación/cancelación, pago) se repite siempre:
 * no es reintentable (D6). Las demás restricciones (FK, CHECK, NOT NULL) tampoco y no se ocultan.
 */
export function isRetryableRefundDbError(error: unknown): boolean {
  const { reason } = describeCashDbError(error)

  if (reason === 'DB_BUSY') return true
  if (reason !== 'DB_CONSTRAINT' || definitiveUniqueField(error)) return false
  const e = error as DbErrorShape
  const dbCode = String(e?.parent?.code ?? e?.original?.code ?? '')
  const message = [e?.message, e?.parent?.message, e?.original?.message].filter(v => typeof v === 'string').join(' ')

  return e?.name === 'SequelizeUniqueConstraintError' || dbCode === '23505' || /UNIQUE constraint failed/i.test(message)
}
export function asGraphql<T>(fn: () => Promise<T>): Promise<T> {
  return fn().catch(error => {
    if (error instanceof RefundError || error instanceof CashError) {
      const details = error instanceof RefundError ? error.details : undefined

      throw new GraphQLError(error.message, { extensions: { code: error.code, ...(details ? { details } : {}) } })
    }
    if (error instanceof AccountingError) throw new GraphQLError(error.message, { extensions: { code: error.code } })
    // Sin SQL ni stacktrace en el mensaje: el detalle queda en el registro del servidor.
    const duplicate = describeCashDbError(error).reason === 'DB_CONSTRAINT' ? definitiveUniqueField(error) : null

    if (duplicate === 'externalReference') {
      throw new GraphQLError('Ese comprobante externo ya está registrado en otra devolución',
        { extensions: { code: 'REFUND_EXTERNAL_REFERENCE_DUPLICATE' } })
    }
    if (duplicate) {
      throw new GraphQLError('La llave o el pago ya pertenecen a otra devolución. Consulta el estado de la devolución y usa una llave nueva si es otra operación.',
        { extensions: { code: 'REFUND_IDEMPOTENCY_CONFLICT' } })
    }
    if (isRetryableRefundDbError(error)) {
      throw new GraphQLError('La base de datos está ocupada o hubo una operación simultánea. Consulta el estado de la devolución y reintenta con la misma llave.',
        { extensions: { code: 'REFUND_RETRYABLE' } })
    }
    throw error
  })
}
/** refunds.approve del rol (o dueño). Sin RBAC en contexto no se amplía la visibilidad. */
function canApproveRefunds(actor: Actor): boolean {
  return Boolean(actor.rbac && (actor.rbac.isOwner || actor.rbac.permissions.refunds?.includes('approve')))
}
/** Tenant and actor ALWAYS come from JWT context, not from mutation arguments. */
/** Nombre visible de un usuario (solo el nombre, sin correo ni teléfono); null si no existe o falla la lectura. */
async function userName (userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null
  try {
    const user = await models.User.schema('public').findOne({ attributes: ['name'], where: { id: userId }, raw: true }) as { name: string | null } | null

    return typeof user?.name === 'string' && user.name.trim() !== '' ? user.name.trim() : null
  } catch { return null }
}

/** Ficha de empleado (eId) del usuario en el comercio de la sesión; null para el dueño sin ficha o si falla la lectura. */
async function employeeId (userId: string | null | undefined, context: GraphQLContext): Promise<string | null> {
  if (!userId) return null
  try {
    const { storeId } = sessionActor(context)
    const employee = await SequelizeEmployeeModel.schema(getTenantName(storeId)).findOne({ attributes: ['eId'], where: { idStore: storeId, idUser: userId }, raw: true }) as { eId: string } | null

    return employee?.eId ?? null
  } catch { return null }
}

export const saleRefundResolvers = {
  SaleRefundView: {
    requestedByName: (refund: { requestedBy?: string | null }) => userName(refund.requestedBy),
    confirmedByName: (refund: { confirmedBy?: string | null }) => userName(refund.confirmedBy),
    requestedByEmployeeId: (refund: { requestedBy?: string | null }, _args: unknown, context: GraphQLContext) => employeeId(refund.requestedBy, context),
    confirmedByEmployeeId: (refund: { confirmedBy?: string | null }, _args: unknown, context: GraphQLContext) => employeeId(refund.confirmedBy, context)
  },
  Query: {
    getSaleRefundAccounting: (_: unknown, args: { saleReference: string }, context: GraphQLContext) =>
      asGraphql(() => {
        const actor = authorizedCash(context, 'audit')

        return new GetRefundAccounting(new SequelizeCashRepository(actor.storeId)).execute(args.saleReference)
      }),
    /**
     * N8 (D8): este libro de liquidación es un listado OPERATIVO (auditoría de caja/pagos), así que el
     * rango se corta en la zona del comercio. El periodo FISCAL de la devolución (reporte de impuestos) y
     * su fecha contable (accountingDate del diario) siguen en hora legal de Colombia (D-1,
     * TAX_REPORT_TIMEZONE en taxes/infrastructure/tax-report.query.ts).
     */
    getRefundSettlementLedger: (_: unknown, args: { from: string; to: string }, context: GraphQLContext) =>
      asGraphql(async () => {
        const actor = authorizedCash(context, 'audit')
        const range = dateRange(args.from, args.to, await loadStoreTimezone(actor.storeId))
        const result = await getRefundSettlementLedger(connect(), getTenantName(actor.storeId), actor.storeId,
          range.start, range.endExclusive)

        return { ...result, from:args.from, to:args.to, timezone:range.timezone, currency:'COP' }
      }),
    getSaleRefundKardexAudit: (_: unknown, args: { refundId: string }, context: GraphQLContext) =>
      asGraphql(() => {
        const actor = authorizedCash(context, 'audit')
        const repo = new SequelizeCashRepository(actor.storeId)
        const work = (tx: import('@modules/cash_management/domain/repositories/cash.repository').TransactionPort) =>
          auditRefundKardexQuantitative(tx, args.refundId, actor.storeId)

        return repo.read ? repo.read(work) : repo.transaction(work)
      }),
    getSaleRefundPreview: (_: unknown, args: { saleReference: string }, context: GraphQLContext) =>
      asGraphql(() => SaleRefundServicesTenantFactory(authorizedCash(context, 'read')).refunds.preview(args.saleReference)),
    quoteSaleRefund: (_: unknown, args: { input: Pick<RequestSaleRefundInput, 'saleReference' | 'scope' | 'items' | 'defaultDisposition'> }, context: GraphQLContext) =>
      asGraphql(() => SaleRefundServicesTenantFactory(authorizedCash(context, 'read')).refunds.quote(args.input)),
    quoteSaleRefundCash: (_: unknown, args: { input: RequestSaleRefundInput }, context: GraphQLContext) =>
      asGraphql(() => SaleRefundServicesTenantFactory(authorizedCash(context, 'read')).refunds.quoteCash(args.input)),
    getRefundCashOptions: (_: unknown, args: Pick<RequestSaleRefundInput, 'saleReference' | 'scope' | 'items' | 'defaultDisposition'>, context: GraphQLContext) =>
      asGraphql(() => SaleRefundServicesTenantFactory(authorizedCash(context, 'read')).refunds.cashOptions(args, CASH_ACCESS_CONFIG.enforceBlindCount)),
    getSaleRefundByKey: (_: unknown, args: { idempotencyKey: string; saleReference: string }, context: GraphQLContext) =>
      asGraphql(() => {
        const actor = authorizedCash(context, 'read')

        return SaleRefundServicesTenantFactory(actor).refunds.findByKey(args.idempotencyKey, args.saleReference, canApproveRefunds(actor))
      }),
    getSaleRefunds: (_: unknown, args: { saleReference: string }, context: GraphQLContext) =>
      asGraphql(() => SaleRefundServicesTenantFactory(authorizedCash(context, 'read')).refunds.list(args.saleReference)),
    getPendingSaleRefunds: (_: unknown, args: { limit?: number | null }, context: GraphQLContext) =>
      asGraphql(() => SaleRefundServicesTenantFactory(authorizedCash(context, 'read')).refunds.pending(args.limit ?? 100))
  },
  Mutation: {
    requestSaleRefund: (_: unknown, args: { input: RequestSaleRefundInput }, context: GraphQLContext) =>
      asGraphql(() => SaleRefundServicesTenantFactory(authorizedCash(context, 'move')).refunds.request(args.input)),
    confirmExternalSaleRefund: (_: unknown, args: { input: ConfirmExternalSaleRefundInput }, context: GraphQLContext) =>
      asGraphql(async () => {
        const actor = authorizedCash(context, 'approve')

        await assertNotManagedByCancellation(actor.storeId, args.input.refundId)

        return SaleRefundServicesTenantFactory(actor).refunds.confirmExternal(args.input)
      }),
    cancelSaleRefund: (_: unknown, args: { input: CancelSaleRefundInput }, context: GraphQLContext) =>
      asGraphql(async () => {
        const actor = authorizedCash(context, 'move')

        await assertNotManagedByCancellation(actor.storeId, args.input.refundId)

        return SaleRefundServicesTenantFactory(actor).refunds.cancel(args.input)
      })
  }
}
