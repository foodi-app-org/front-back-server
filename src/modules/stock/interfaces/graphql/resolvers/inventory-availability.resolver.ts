import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import type { GraphQLContext } from '@shared/types/context'

import { AdjustInventoryUseCase, InventoryAdjustmentError, type AdjustInventoryInput } from '../../../application/use-cases/adjust-inventory.usecase'
import type { InventoryUnitType } from '../../../domain/inventory-reservation'
import { scheduleInventoryFlush } from '../../../infrastructure/outbox/inventory-outbox.relay'
import { availabilityOf } from '../../../infrastructure/reservations/availability.loader'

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
    }
  },
  Query: {
    inventoryCommitments: async (_: unknown, args: { unitType: string; unitId: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)
      const unitType: InventoryUnitType = args.unitType === 'EXTRA' ? 'EXTRA' : 'PRODUCT'
      const cash = new SequelizeCashRepository(storeId)
      const rows = await (cash.read ? cash.read.bind(cash) : cash.transaction.bind(cash))(tx => tx.query<Record<string, unknown>>(
        `SELECT r."reservationId",r."tableId",t."tableName",r."sessionId",r."quantity",
                (r."quantity"-r."consumedQty"-r."releasedQty") AS "outstanding",r."createdBy",r."createdAt"
           FROM ${tx.table('inventory_reservations')} AS r
           LEFT JOIN ${tx.table('store_tables')} AS t ON t."tableId"=r."tableId"
          WHERE r."idStore"=:store AND r."status"='ACTIVE' AND r."unitType"=:unitType AND r."unitId"=:unitId
          ORDER BY r."createdAt"`, { store: storeId, unitType, unitId: args.unitId }))

      return rows.map(row => ({
        ...row,
        quantity: Number(row.quantity),
        outstanding: Number(row.outstanding),
        createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt)
      }))
    }
  }
}
