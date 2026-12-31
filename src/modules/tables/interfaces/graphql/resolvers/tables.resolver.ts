import { randomUUID } from 'node:crypto'

import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'

import { GraphQLContext } from '../../../../../shared/types/context'
import {
 TableCatalogError, type TableChanges, type TableDraft
} from '../../../application/use-cases/manage-tables.usecase'
import { Table, TableStateEnum } from '../../../domain/entities/tables.entity'
import { busTableActivityPublisher } from '../../../infrastructure/realtime/table-activity'
import { TableServicesFactory } from '../../../infrastructure/services'

/**
 * Maps domain Table entity to GraphQL StoreTable.
 * @param table - Domain table.
 * @returns GraphQL table.
 */
const mapTableToGraphQL = (table: Table) => ({
  tableId: table.tableId,
  tableName: table.tableName,
  seats: table.seats,
  section: table.section,
  tableState: table.tableState,
  createdAt: table.createdAt,
  updatedAt: table.updatedAt
})
/**
 * Committed catalog change: every device reloads its floor (no session → full reload).
 * @param context - Request context.
 * @param tableId - Changed table ('*' for a batch).
 */
const announce = (context: GraphQLContext, tableId: string): void => {
  let actorId = 'system'

  try { actorId = sessionActor(context).id } catch { /* anonymous: still announce */ }
  busTableActivityPublisher.publish({
    eventId: randomUUID(),
    eventType: 'TABLE_CATALOG_CHANGED',
    storeId: context?.restaurant ?? '',
    tableId,
    sessionId: null,
    saleId: null,
    version: null,
    occurredAt: new Date().toISOString(),
    actorId
  })
}
/**
 * Rule violations → `{ success:false, code, errors }` (the UI shows them next to the field).
 * @param error - Thrown error.
 * @returns GraphQL failure payload.
 */
const failure = (error: unknown) => {
  if (error instanceof TableCatalogError) {
    return { success: false, message: error.message, code: error.code, errors: error.errors.map(item => ({ ...item, path: [item.path] })), data: null }
  }
  throw error
}

export const tableResolvers = {
  Query: {
    storeTables: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const tables = await TableServicesFactory(context?.restaurant ?? '').getAll.execute()

      return tables.map(mapTableToGraphQL)
    }
  },

  Mutation: {
    storeTablesCreate: async (_: unknown, args: { tables: TableDraft[] }, context: GraphQLContext) => {
      try {
        const tables = await TableServicesFactory(context?.restaurant ?? '').manage.create(args.tables ?? [])

        announce(context, '*')

        return {
          success: true,
          message: tables.length === 1 ? `Mesa «${tables[0].tableName}» creada` : `${tables.length} mesas creadas`,
          code: null,
          errors: null,
          data: tables.map(mapTableToGraphQL)
        }
      } catch (error) {
        return failure(error)
      }
    },

    saveFloorLayout: async (_: unknown, args: { tables: Array<{ tableId: string; layout: unknown }> }, context: GraphQLContext) => {
      try {
        const saved = await TableServicesFactory(context?.restaurant ?? '').manage.saveLayout(args.tables ?? [])

        announce(context, '*')

        return { success: true, message: 'Distribución guardada', code: null, saved }
      } catch (error) {
        if (error instanceof TableCatalogError) return { success: false, message: error.message, code: error.code, saved: 0 }
        throw error
      }
    },

    updateStoreTable: async (
      _: unknown,
      args: { tableId: string; tableName?: string | null; seats?: number | null; section?: string | null; tableState?: number | null; active?: boolean | null },
      context: GraphQLContext
    ) => {
      const changes: TableChanges = {
        tableName: args.tableName,
        seats: args.seats,
        section: args.section,
        // `tableState` kept for older clients: 0 = inactive, anything else = active.
        active: args.active ?? (args.tableState === null || args.tableState === undefined ? null : args.tableState !== TableStateEnum.UNAVAILABLE)
      }

      try {
        const table = await TableServicesFactory(context?.restaurant ?? '').manage.update(args.tableId, changes)

        announce(context, args.tableId)

        return { success: true, message: 'Mesa actualizada', code: null, errors: null, data: mapTableToGraphQL(table) }
      } catch (error) {
        return failure(error)
      }
    }
  }
}
