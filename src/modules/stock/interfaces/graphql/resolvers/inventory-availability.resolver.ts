import { GraphQLError } from 'graphql'

import { handlesTab, handlesWaitlistOrder, releaseAnomaliesAccess, visibilityScopes } from '@shared/infrastructure/authorization/visibility-scope'

import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import type { GraphQLContext } from '@shared/types/context'

import { CommitmentLocatorError, LocateCommitmentsUseCase } from '../../../application/use-cases/locate-commitments.usecase'
import { ReleaseAnomaliesError, ReleaseAnomalousCommitmentsUseCase, type ReleaseAnomaliesInput } from '../../../application/use-cases/release-anomalous-commitments.usecase'
import { AdjustInventoryUseCase, InventoryAdjustmentError, type AdjustInventoryInput } from '../../../application/use-cases/adjust-inventory.usecase'
import type { InventoryUnitType } from '../../../domain/inventory-reservation'
import { describeStockMovement, type StockMovementView } from '../../../domain/stock-movement'
import { scheduleInventoryFlush } from '../../../infrastructure/outbox/inventory-outbox.relay'
import { availabilityOf } from '../../../infrastructure/reservations/availability.loader'
import { STOCK_RECONCILIATION_REPLACEMENTS, stockReconciliationQuery, toStockReconciliationRow, type StockReconciliationRow } from '../../../infrastructure/repositories/stock-reconciliation-sql'

type ProductParent = { pId?: string; stock?: unknown; manageStock?: unknown; dataValues?: { pId?: string; stock?: unknown; manageStock?: unknown } }
type ExtraParent = { exPid?: string; stock?: unknown; manageStock?: unknown; dataValues?: { exPid?: string; stock?: unknown; manageStock?: unknown } }

const product = (parent: ProductParent, context: GraphQLContext) => {
  const source = parent?.dataValues ?? parent

  return availabilityOf(context, 'PRODUCT', source?.pId, source ?? {})
}
const extra = (parent: ExtraParent, context: GraphQLContext) => {
  const source = parent?.dataValues ?? parent

  return availabilityOf(context, 'EXTRA', source?.exPid, source ?? {})
}

export const inventoryAvailabilityResolvers = {
  ProductFood: {
    reservedStock: async (parent: ProductParent, _: unknown, context: GraphQLContext) => (await product(parent, context)).reserved,
    availableStock: async (parent: ProductParent, _: unknown, context: GraphQLContext) => (await product(parent, context)).available,
    shortageStock: async (parent: ProductParent, _: unknown, context: GraphQLContext) => (await product(parent, context)).shortage
  },
  ExtProductFood: {
    reservedStock: async (parent: ExtraParent, _: unknown, context: GraphQLContext) => (await extra(parent, context)).reserved,
    availableStock: async (parent: ExtraParent, _: unknown, context: GraphQLContext) => (await extra(parent, context)).available,
    shortageStock: async (parent: ExtraParent, _: unknown, context: GraphQLContext) => (await extra(parent, context)).shortage
  },
  Mutation: {
    adjustInventoryStock: async (_: unknown, args: { input: AdjustInventoryInput }, context: GraphQLContext) => {
      const actor = sessionActor(context)
      const access = context.access
      const canApprove = Boolean(access && access.idStore === actor.storeId &&
        (access.isOwner || ((access.permissions as Record<string, string[]>)?.inventory ?? []).includes('approve')))
      try {
        const result = await new AdjustInventoryUseCase(actor.storeId, new SequelizeCashRepository(actor.storeId))
          .execute(args.input, { id: actor.id, canApprove })
        scheduleInventoryFlush(actor.storeId)

        return {
          success: true,
          message: result.shortage > 0
            ? `Ajuste registrado. Faltan ${result.shortage} unidades para cubrir lo comprometido en mesas.`
            : 'Ajuste de inventario registrado.',
          code: result.shortage > 0 ? 'INVENTORY_SHORTAGE' : null,
          details: null,
          ...result
        }
      } catch (error) {
        if (error instanceof InventoryAdjustmentError) return { success: false, message: error.message, code: error.code, details: error.details }
        throw error
      }
    },
    releaseAnomalousCommitments: async (_: unknown, args: { input: ReleaseAnomaliesInput }, context: GraphQLContext) => {
      const actor = sessionActor(context)
      try {
        const result = await new ReleaseAnomalousCommitmentsUseCase(actor.storeId, new SequelizeCashRepository(actor.storeId))
          .execute(args.input ?? { unitType: '', unitId: '' }, { id: actor.id, canRelease: releaseAnomaliesAccess(context.access, actor.storeId) })
        if (!result.dryRun && result.released > 0) scheduleInventoryFlush(actor.storeId)
        const message = result.origins.length === 0
          ? 'No hay reservas anómalas para liberar.'
          : result.dryRun
            ? `Se liberarían ${result.released} unidades de ${result.origins.length} ${result.origins.length === 1 ? 'origen' : 'orígenes'}.`
            : `Se liberaron ${result.released} unidades.`

        return { success: true, message, code: null, dryRun: result.dryRun, released: result.released, origins: result.origins }
      } catch (error) {
        if (error instanceof ReleaseAnomaliesError) return { success: false, message: error.message, code: error.code, dryRun: args.input?.dryRun !== false, released: 0, origins: [] }
        throw error
      }
    }
  },
  Query: {
    productStockMovements: async (_: unknown, args: { pId: string; limit?: number | null }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)
      const limit = Math.max(1, Math.min(50, Math.trunc(Number(args.limit ?? 8)) || 8))
      const cash = new SequelizeCashRepository(storeId)
      const rows = await (cash.read ? cash.read.bind(cash) : cash.transaction.bind(cash))(tx => tx.query<Record<string, unknown>>(
        `SELECT "id","type","delta","meta","createdAt" FROM ${tx.table('stock_history')}
          WHERE "pId"=:pId ORDER BY "createdAt" DESC LIMIT ${limit + 10}`, { pId: String(args.pId) }))

      return rows.map(row => describeStockMovement(row as never)).filter((movement): movement is StockMovementView => movement !== null).slice(0, limit)
    },
    stockReconciliation: async (_: unknown, _args: unknown, context: GraphQLContext): Promise<StockReconciliationRow[]> => {
      const { storeId } = sessionActor(context)
      const cash = new SequelizeCashRepository(storeId)
      const rows = await (cash.read ? cash.read.bind(cash) : cash.transaction.bind(cash))(tx =>
        tx.query<Record<string, unknown>>(stockReconciliationQuery(name => tx.table(name)), { ...STOCK_RECONCILIATION_REPLACEMENTS }))

      return rows.map(toStockReconciliationRow)
    },
    inventoryCommitmentLocator: async (_: unknown, args: { unitType: string; unitId: string }, context: GraphQLContext) => {
      const actor = sessionActor(context)
      const access = context.access
      const cash = new SequelizeCashRepository(actor.storeId)
      const read = (cash.read ? cash.read.bind(cash) : cash.transaction.bind(cash)) as ConstructorParameters<typeof LocateCommitmentsUseCase>[1]
      try {
        return await new LocateCommitmentsUseCase(actor.storeId, read).execute(args, {
          userId: actor.id,
          scopes: visibilityScopes(access, actor.storeId),
          isOwner: Boolean(access && access.idStore === actor.storeId && access.isOwner)
        })
      } catch (error) {
        if (error instanceof CommitmentLocatorError) throw new GraphQLError(error.message, { extensions: { code: 'BAD_USER_INPUT', reason: error.code } })
        throw error
      }
    },
    inventoryCommitments: async (_: unknown, args: { unitType: string; unitId: string }, context: GraphQLContext) => {
      const { storeId, id: viewerId } = sessionActor(context)
      const scopes = visibilityScopes(context.access, storeId)
      const unitType: InventoryUnitType = args.unitType === 'EXTRA' ? 'EXTRA' : 'PRODUCT'
      const cash = new SequelizeCashRepository(storeId)
      const rows = await (cash.read ? cash.read.bind(cash) : cash.transaction.bind(cash))(tx => tx.query<Record<string, unknown>>(
        `SELECT r."reservationId",r."tableId",t."tableName",r."sessionId",r."quantity",r."sourceType",
                (r."quantity"-r."consumedQty"-r."releasedQty") AS "outstanding",r."createdBy",r."createdAt",
                s."openedBy" AS "sessionOpenedBy",s."assignedTo" AS "sessionAssignedTo",
                p."createdBy" AS "pendingCreatedBy",p."claimedBy" AS "pendingClaimedBy"
           FROM ${tx.table('inventory_reservations')} AS r
           LEFT JOIN ${tx.table('store_tables')} AS t ON t."tableId"=r."tableId"
           LEFT JOIN ${tx.table('table_sessions')} AS s ON s."sessionId"=r."sessionId" AND r."sourceType"<>'PENDING_SALE_LINE'
           LEFT JOIN ${tx.table('pending_sales')} AS p ON p."id"=r."sessionId" AND r."sourceType"='PENDING_SALE_LINE'
          WHERE r."idStore"=:store AND r."status"='ACTIVE' AND r."unitType"=:unitType AND r."unitId"=:unitId
          ORDER BY r."createdAt"`, { store: storeId, unitType, unitId: args.unitId }))

      // Same visibility policy as the locator: OWN only lists the origins it handles (the aggregate
      // units of the rest stay available through reservedStock/availableStock).
      const text = (value: unknown): string | null => value === null || value === undefined ? null : String(value)
      const visible = rows.filter(row => row.sourceType === 'PENDING_SALE_LINE'
        ? scopes.orders === 'ALL' || handlesWaitlistOrder({ createdBy: text(row.pendingCreatedBy), claimedBy: text(row.pendingClaimedBy) }, viewerId)
        : scopes.tables === 'ALL' || handlesTab({ assignedTo: text(row.sessionAssignedTo), openedBy: text(row.sessionOpenedBy) }, viewerId))

      return visible.map(({ sourceType: _source, sessionOpenedBy: _opened, sessionAssignedTo: _assigned, pendingCreatedBy: _created, pendingClaimedBy: _claimed, ...row }) => ({
        ...row,
        quantity: Number(row.quantity),
        outstanding: Number(row.outstanding),
        createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt)
      }))
    }
  }
}
