import { GraphQLError } from 'graphql'
import { AccountingError } from '@modules/accounting/domain/journal'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { ValuationError } from '@modules/inventory_valuation/domain/valuation'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import { hasPermission } from '@shared/infrastructure/authorization/permission-catalog'
import { handlesTab, handlesWaitlistOrder, releaseAnomaliesAccess, visibilityScopes } from '@shared/infrastructure/authorization/visibility-scope'
import type { GraphQLContext } from '@shared/types/context'

import {
 type AdjustInventoryInput,AdjustInventoryUseCase, InventoryAdjustmentError
} from '../../../application/use-cases/adjust-inventory.usecase'
import {
 DisableProductError, type DisableProductInput,DisableProductInventoryUseCase
} from '../../../application/use-cases/disable-product-inventory.usecase'
import {
 type HoldInventoryLotInput,HoldInventoryLotUseCase, InventoryLotChangedError
} from '../../../application/use-cases/hold-inventory-lot.usecase'
import { CommitmentLocatorError, LocateCommitmentsUseCase } from '../../../application/use-cases/locate-commitments.usecase'
import { type RegisterInventoryEntryInput,RegisterInventoryEntryUseCase } from '../../../application/use-cases/register-inventory-entry.usecase'
import {
 ReleaseAnomaliesError, type ReleaseAnomaliesInput,ReleaseAnomalousCommitmentsUseCase
} from '../../../application/use-cases/release-anomalous-commitments.usecase'
import { InventoryEntryError } from '../../../domain/inventory-entry'
import { InventoryLotError } from '../../../domain/inventory-lots'
import type { InventoryUnitRef, InventoryUnitType } from '../../../domain/inventory-reservation'
import {
 aggregateMovementsByMonth, describeStockMovement, type StockMovementView
} from '../../../domain/stock-movement'
import { InventoryLotReader } from '../../../infrastructure/lots/inventory-lot.reader'
import { storeToday } from '../../../infrastructure/lots/store-today'
import { publishInventoryRemoval, scheduleInventoryFlush } from '../../../infrastructure/outbox/inventory-outbox.relay'
import { hasKardexRollup } from '../../../infrastructure/persistence/kardex-rollup'
import { heldInventoryOf, inactiveInventoryOf } from '../../../infrastructure/repositories/inactive-inventory.queries'
import {
 kardexMonthsOf, kardexMovementsBetween, recentKardexMovements
} from '../../../infrastructure/repositories/stock-history.queries'
import {
 STOCK_RECONCILIATION_REPLACEMENTS, stockReconciliationQuery, type StockReconciliationRow,toStockReconciliationRow
} from '../../../infrastructure/repositories/stock-reconciliation-sql'
import {
 availabilityOf, blockedOf, openOrderUnitsOf
} from '../../../infrastructure/reservations/availability.loader'
import { InventoryMovementError } from '../../../infrastructure/valued-movement'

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
/** El costo y el proveedor se muestran con el mismo permiso que la valoración de inventario. */
/** Los costos exigen compras, inventario o finanzas. */
const seesCosts = (context: GraphQLContext, storeId: string): boolean => {
  const access = context.access

  return Boolean(access && access.idStore === storeId &&
    (access.isOwner || (['purchases', 'inventory', 'finance'] as const).some(view => hasPermission(access.permissions, view, 'read'))))
}
const lotReader = (context: GraphQLContext): InventoryLotReader => {
  const { storeId } = sessionActor(context)

  return new InventoryLotReader(storeId, seesCosts(context, storeId))
}
const unitRef = (args: { unitType?: string | null, unitId: string }): InventoryUnitRef => ({ unitType: args.unitType === 'EXTRA' ? 'EXTRA' : 'PRODUCT', unitId: String(args.unitId) })
const lotRead = async <T>(run: () => Promise<T>): Promise<T> => {
  try { return await run() } catch (error) {
    if (error instanceof InventoryLotError) throw new GraphQLError(error.message, { extensions: { code: 'BAD_USER_INPUT', reason: error.code } })
    throw error
  }
}

export const inventoryAvailabilityResolvers = {
  ProductFood: {
    reservedStock: async (parent: ProductParent, _: unknown, context: GraphQLContext) => (await product(parent, context)).reserved,
    blockedStock: async (parent: ProductParent, _: unknown, context: GraphQLContext) => blockedOf(context, 'PRODUCT', (parent?.dataValues ?? parent)?.pId),
    availableStock: async (parent: ProductParent, _: unknown, context: GraphQLContext) => (await product(parent, context)).available,
    shortageStock: async (parent: ProductParent, _: unknown, context: GraphQLContext) => (await product(parent, context)).shortage,
    openOrderUnits: async (parent: ProductParent, _: unknown, context: GraphQLContext) => {
      const source = parent?.dataValues ?? parent

      return openOrderUnitsOf(context, source?.pId, source ?? {})
    }
  },
  ExtProductFood: {
    reservedStock: async (parent: ExtraParent, _: unknown, context: GraphQLContext) => (await extra(parent, context)).reserved,
    blockedStock: async (parent: ExtraParent, _: unknown, context: GraphQLContext) => blockedOf(context, 'EXTRA', (parent?.dataValues ?? parent)?.exPid),
    availableStock: async (parent: ExtraParent, _: unknown, context: GraphQLContext) => (await extra(parent, context)).available,
    shortageStock: async (parent: ExtraParent, _: unknown, context: GraphQLContext) => (await extra(parent, context)).shortage
  },
  Mutation: {
    registerInventoryEntry: async (_: unknown, args: { input: RegisterInventoryEntryInput }, context: GraphQLContext) => {
      const actor = sessionActor(context)
      const access = context.access
      const allowed = (view: string, action: string): boolean => Boolean(access && access.idStore === actor.storeId &&
        (access.isOwner || ((access.permissions as Record<string, string[]>)?.[view] ?? []).includes(action)))

      try {
        const result = await new RegisterInventoryEntryUseCase(actor.storeId)
          .execute(args.input, { id: actor.id, canOpen: allowed('finance', 'approve'), canAdjust: allowed('inventory', 'update') })

        scheduleInventoryFlush(actor.storeId)

        return { success: true, code: null, message: `Entrada registrada: ${result.units === 1 ? '1 unidad' : `${result.units} unidades`}. Quedan ${result.stock}.`, ...result }
      } catch (error) {
        if (error instanceof InventoryEntryError || error instanceof InventoryMovementError || error instanceof ValuationError || error instanceof AccountingError) {
          return { success: false, message: error.message, code: error.code }
        }
        throw error
      }
    },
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
            ? `Ajuste registrado. Faltan ${result.shortage} unidades para cubrir lo comprometido en mesas o pedidos en espera.`
            : 'Ajuste de inventario registrado.',
          code: result.shortage > 0 ? 'INVENTORY_SHORTAGE' : null,
          details: null,
          ...result
        }
      } catch (error) {
        if (error instanceof InventoryAdjustmentError) return { success: false, message: error.message, code: error.code, details: error.details, stock: error.code === 'INVENTORY_STOCK_CHANGED' ? error.details?.onHand : null }
        if (error instanceof InventoryLotError) return { success: false, message: error.message, code: error.code, details: null }
        throw error
      }
    },
    holdInventoryLot: async (_: unknown, args: { input: HoldInventoryLotInput }, context: GraphQLContext) => {
      const actor = sessionActor(context)
      const access = context.access
      const canApprove = Boolean(access && access.idStore === actor.storeId && (access.isOwner || hasPermission(access.permissions, 'inventory', 'approve')))

      try {
        const result = await new HoldInventoryLotUseCase(actor.storeId).execute(args.input, { id: actor.id, canApprove })

        scheduleInventoryFlush(actor.storeId)

        return { success: true, message: result.blockedQty > 0 ? `${result.blockedQty} unidades apartadas de la venta` : 'Las unidades vuelven a estar disponibles', code: null, blockedQty: result.blockedQty }
      } catch (error) {
        if (error instanceof InventoryLotError) return { success: false, message: error.message, code: error.code, blockedQty: error instanceof InventoryLotChangedError ? error.blockedQty : null }
        throw error
      }
    },
    disableProductWithInventory: async (_: unknown, args: { input: DisableProductInput }, context: GraphQLContext) => {
      const actor = sessionActor(context)
      const access = context.access
      const canApprove = Boolean(access && access.idStore === actor.storeId &&
        (access.isOwner || ((access.permissions as Record<string, string[]>)?.inventory ?? []).includes('approve')))

      try {
        // Dar de baja stock es una operación de inventario: exige su permiso además del de productos.
        if (args.input?.inventory === 'WRITE_OFF') {
          try {
            requirePermission(context, 'inventory', 'update')
          } catch {
            return { success: false, message: 'Dar de baja inventario requiere permiso de inventario', code: 'INVENTORY_PERMISSION_DENIED', details: null }
          }
        }
        const result = await new DisableProductInventoryUseCase(actor.storeId, new SequelizeCashRepository(actor.storeId))
          .execute(args.input, { id: actor.id, canApprove })

        scheduleInventoryFlush(actor.storeId)
        // Los POS y la edición dejan de ofrecer el producto y sus extras al instante.
        if (result.stateChanged) publishInventoryRemoval(actor.storeId, result.affected)
        const writtenOffUnits = result.writtenOff.reduce((sum, unit) => sum + unit.units, 0)
        const state = result.stateChanged ? 'Producto desactivado.' : 'El producto sigue desactivado.'
        const committed = result.committedUnits > 0 ? ` Quedan ${result.committedUnits} unidades comprometidas en cuentas o pedidos.` : ''
        const message = result.mode === 'WRITE_OFF'
          ? writtenOffUnits > 0
            ? `${state} Se dieron de baja ${writtenOffUnits} unidades (producto y complementos).${committed}`
            : `${state} No había unidades libres para dar de baja.${committed}`
          : result.stateChanged ? 'Producto desactivado. El inventario se conserva y vuelve al restaurarlo.' : 'El producto ya estaba desactivado.'

        return {
          success: true,
          message,
          code: null,
          details: null,
          pId: result.pId,
          stateChanged: result.stateChanged,
          writtenOffUnits,
          keptUnits: result.keptUnits
        }
      } catch (error) {
        if (error instanceof DisableProductError) return { success: false, message: error.message, code: error.code, details: error.details }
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
    inventoryLots: async (_: unknown, args: { unitType?: string | null, unitId: string, includeEmpty?: boolean | null }, context: GraphQLContext) =>
      await lotRead(async () => await lotReader(context).summary(unitRef(args), args.includeEmpty === true, await storeToday(sessionActor(context).storeId))),
    inventoryMovements: async (_: unknown, args: { unitType?: string | null, unitId: string, first?: number | null, after?: string | null }, context: GraphQLContext) =>
      await lotRead(async () => await lotReader(context).movements(unitRef(args), Math.max(1, Math.min(50, Math.trunc(Number(args.first ?? 10)) || 10)), args.after ?? null)),
    saleInventoryLots: async (_: unknown, args: { saleReference: string }, context: GraphQLContext) => await lotReader(context).sale(String(args.saleReference)),
    inventoryOriginReport: async (_: unknown, args: { from: string, to: string }, context: GraphQLContext) => {
      const [from, to] = [Date.parse(args.from), Date.parse(args.to)]

      if (Number.isNaN(from) || Number.isNaN(to) || from >= to) throw new GraphQLError('El periodo no es válido', { extensions: { code: 'BAD_USER_INPUT' } })

      return await lotReader(context).report(from, to)
    },
    inventoryEntryContext: async (_: unknown, args: { unitType?: string | null, unitId: string }, context: GraphQLContext) =>
      await new RegisterInventoryEntryUseCase(sessionActor(context).storeId).context(args.unitType, args.unitId),
    productDisableImpact: async (_: unknown, args: { pId: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      try {
        const cash = new SequelizeCashRepository(storeId)
        const impact = await new DisableProductInventoryUseCase(storeId, cash).impact(args.pId)

        return { ...impact, held: await cash.read(async tx => await heldInventoryOf(tx, storeId, impact.pId, seesCosts(context, storeId))) }
      } catch (error) {
        if (error instanceof DisableProductError) throw new GraphQLError(error.message, { extensions: { code: 'BAD_USER_INPUT', reason: error.code } })
        throw error
      }
    },
    inactiveInventory: async (_: unknown, args: { pIds: string[] }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)
      const cash = new SequelizeCashRepository(storeId)

      return await cash.read(async tx => await inactiveInventoryOf(tx, storeId, (args.pIds ?? []).slice(0, 100), seesCosts(context, storeId)))
    },
    productStockMovements: async (_: unknown, args: { pId: string; limit?: number | null }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)
      const limit = Math.max(1, Math.min(50, Math.trunc(Number(args.limit ?? 8)) || 8))
      const cash = new SequelizeCashRepository(storeId)
      const rows = await (cash.read ? cash.read.bind(cash) : cash.transaction.bind(cash))(tx => recentKardexMovements(tx, String(args.pId), limit + 10))

      return rows.map(row => describeStockMovement(row as never)).filter((movement): movement is StockMovementView => movement !== null).slice(0, limit)
    },
    productStockMovementsByMonth: async (_: unknown, args: { pId: string; year?: number | null; timezone?: string | null }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)
      const timezone = args.timezone || 'America/Bogota'

      try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }) } catch { throw new Error('Zona horaria inválida.') }
      const current = Number(new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric' }).format(new Date()))
      const year = args.year ?? current

      if (!Number.isInteger(year) || year < 2000 || year > current + 1) throw new Error('Año inválido.')
      // Margen de un día: el mes se decide en la zona del negocio, no en UTC.
      const from = new Date(Date.UTC(year, 0, 1) - 36 * 3600 * 1000).toISOString()
      const to = new Date(Date.UTC(year + 1, 0, 1) + 36 * 3600 * 1000).toISOString()
      const cash = new SequelizeCashRepository(storeId)
      const read = cash.read ? cash.read.bind(cash) : cash.transaction.bind(cash)
      // Rollup per 15-minute slot (kardex-rollup.ts): constant time whatever the movements of the year.
      const months = await read(tx => kardexMonthsOf(tx, String(args.pId), year, timezone))

      if (months) return months
      const rows = await read(tx => kardexMovementsBetween(tx, String(args.pId), from, to))

      return aggregateMovementsByMonth(
        rows.map(row => describeStockMovement(row as never)).filter((movement): movement is StockMovementView => movement !== null),
        year,
        timezone
      )
    },
    stockReconciliation: async (_: unknown, _args: unknown, context: GraphQLContext): Promise<StockReconciliationRow[]> => {
      const { storeId } = sessionActor(context)
      const cash = new SequelizeCashRepository(storeId)
      const rows = await (cash.read ? cash.read.bind(cash) : cash.transaction.bind(cash))(async tx =>
        await tx.query<Record<string, unknown>>(stockReconciliationQuery(name => tx.table(name), { rollup: await hasKardexRollup(tx) }), { ...STOCK_RECONCILIATION_REPLACEMENTS }))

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
          WHERE r."idStore"=:store AND r."status"='ACTIVE' AND r."unitType"=:unitType AND r."unitId"=:unitId AND r."sourceType" NOT IN ('LOT_HOLD','WALLET_CHECKOUT_LINE')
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
