import { CashError, signedDecimal } from '@modules/cash_management/domain/services/cash-money'
import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { LicensingError } from '@modules/licensing/domain/license'
import { LicensingServices } from '@modules/licensing/main/licensing.factory'
import { resolveMembership } from '@shared/infrastructure/authorization/access-resolver'
import { AUTH_ERRORS, enforcePolicy } from '@shared/infrastructure/authorization/authorize'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'
import { visibilityScope } from '@shared/infrastructure/authorization/visibility-scope'
import type { GraphQLContext } from '@shared/types/context'
import { LogDanger } from '@shared/utils/logger.utils'
import { GraphQLError } from 'graphql'

import type { FloorEntry, SessionView } from '../../../application/table-sessions.service'
import { TableSessionError } from '../../../domain/table-session'
import { printTableTicket } from '../../../infrastructure/print/table-ticket.printer'
import { sessionProductLoader, type SessionProductRow } from '../../../infrastructure/queries/session-products'
import { canHandleTables, listTableAssignees } from '../../../infrastructure/queries/table-assignees'
import { TableSessionsFactory } from '../../../main/factories/table-sessions.factory'

const print = async (context: GraphQLContext, build: (storeId: string) => Promise<Parameters<typeof printTableTicket>[1]>, done: string,
  onPrinted?: (storeId: string) => Promise<void>) => {
  try {
    const { storeId } = actorOf(context)
    const printed = await printTableTicket(storeId, await build(storeId))

    // The paper is already out: failing to record it must not report a failed print.
    if (printed) await onPrinted?.(storeId).catch(error => LogDanger(`table ticket not recorded: ${error instanceof Error ? error.message : String(error)}`))

    return printed
      ? { success: true, message: done, data: null }
      : { success: false, message: 'No fue posible imprimir. Revisa la impresora.', data: null }
  } catch (error) {
    if (error instanceof TableSessionError) return { success: false, message: error.message, data: null }
    LogDanger(`table ticket print failed: ${error instanceof Error ? error.message : String(error)}`)

    return { success: false, message: 'No fue posible imprimir. Revisa la impresora.', data: null }
  }
}
const money = (minor: bigint | string): string => signedDecimal(BigInt(minor))

export const sessionToGraphQL = ({ session, items, totals, tables }: SessionView) => ({
  ...session,
  mergedIntoSessionId: session.mergedIntoSessionId ?? null,
  tables: tables ?? null,
  orderCount: totals.orderCount,
  itemCount: totals.itemCount,
  consumedTotal: money(totals.consumedMinor),
  paidTotal: money(totals.paidMinor),
  pendingTotal: money(totals.pendingMinor),
  items: items.map(item => ({
    ...item,
    unitPrice: money(item.unitPriceMinor),
    lineTotal: money(item.lineTotalMinor),
    extras: item.extras.map(extra => ({ ...extra, unitPrice: money(extra.unitPriceMinor) }))
  }))
})

const floorToGraphQL = ({ table, status, session, restricted, linkedTo }: FloorEntry) => ({
  ...table,
  status,
  session: session ? sessionToGraphQL(session) : null,
  restricted,
  linkedTo
})

/** The store comes ONLY from the authenticated session; the actor is recorded on every write. */
export const actorOf = (context: GraphQLContext) => {
  const actor = sessionActor(context)

  // Visibility policy: OWN only reaches the tabs assigned to this employee (tables.read_all or owner = ALL).
  return { id: actor.id, storeId: actor.storeId, scope: visibilityScope(context.access, actor.storeId, 'tables') }
}

const canApprove = (context: GraphQLContext): boolean => {
  const access = context.access

  // Grants of ANOTHER store never apply (the store comes from the session).
  if (!access || access.idStore !== actorOf(context).storeId) return false

  return access.isOwner || ((access.permissions as Record<string, string[]>)?.tables ?? []).includes('approve')
}

type Write = (context: GraphQLContext) => Promise<SessionView | null>

const mutate = async (context: GraphQLContext, message: string, write: Write) => {
  try {
    const view = await write(context)

    return { success: true, message, code: null, session: view ? sessionToGraphQL(view) : null }
  } catch (error) {
    if (error instanceof TableSessionError) {
      return { success: false, message: error.message, code: error.code, details: error.details, session: null }
    }
    if (error instanceof CashError || error instanceof LicensingError) {
      return { success: false, message: error.message, code: error.code, session: null }
    }
    LogDanger(`table session mutation failed: ${error instanceof Error ? error.message : String(error)}`)

    return { success: false, message: 'No fue posible actualizar la mesa. Intenta de nuevo.', code: 'INTERNAL_ERROR', session: null }
  }
}

type Input<T> = { input: T }
const service = (context: GraphQLContext) => TableSessionsFactory(actorOf(context).storeId)
/**
 * Field resolvers are not wrapped by applyAuthorization (only Query/Mutation are): a role with
 * tables.read alone must not read catalog/inventory data (prices, stock) through a tab line.
 * Same policy as the product catalog queries; any denial reads as "no product data".
 */
const canReadCatalog = async (context: GraphQLContext): Promise<boolean> => {
  try {
    await enforcePolicy(QUERY_POLICIES.productFoodsOne, context)

    return true
  } catch (error) {
    const code = error instanceof GraphQLError ? error.extensions?.code : undefined

    // An authorization denial is the expected "no access"; anything else is a failure worth a trace.
    if (!(typeof code === 'string' && code in AUTH_ERRORS)) {
      LogDanger(`table session catalog access check failed: ${error instanceof Error ? error.message : String(error)}`)
    }

    return false
  }
}
/** Catalog product of a line; a lookup failure degrades to "no product data", never breaks the tab. */
const lineProduct = async (parent: { pId?: string | null }, context: GraphQLContext): Promise<SessionProductRow | null> => {
  if (!parent?.pId) return null
  if (!(await canReadCatalog(context))) return null
  try {
    return await sessionProductLoader(context, actorOf(context).storeId).load(String(parent.pId))
  } catch (error) {
    LogDanger(`table session product lookup failed: ${error instanceof Error ? error.message : String(error)}`)

    return null
  }
}

export const tableSessionsResolvers = {
  TableSessionItem: {
    product: (parent: { pId?: string | null }, _: unknown, context: GraphQLContext) => lineProduct(parent, context),
    productCategory: async (parent: { pId?: string | null }, _: unknown, context: GraphQLContext) => (await lineProduct(parent, context))?.categoryName ?? null
  },
  Query: {
    tableFloor: async (_: unknown, __: unknown, context: GraphQLContext) => (await service(context).floor(actorOf(context))).map(floorToGraphQL),
    tableSession: async (_: unknown, args: { sessionId: string }, context: GraphQLContext) => {
      let view: SessionView | null

      try {
        view = await service(context).get(args.sessionId, actorOf(context))
      } catch (error) {
        // Another employee's tab reads as missing: no existence oracle by id.
        if (error instanceof TableSessionError && error.code === 'TABLE_SESSION_FORBIDDEN') return null
        throw error
      }

      return view ? sessionToGraphQL(view) : null
    },
    tableSessionHistory: async (_: unknown, args: { tableId?: string | null; limit?: number | null }, context: GraphQLContext) =>
      (await service(context).history(args.tableId ?? null, args.limit ?? 20, actorOf(context))).map(sessionToGraphQL),
    tableSessionAssignees: async (_: unknown, __: unknown, context: GraphQLContext) => listTableAssignees(actorOf(context).storeId)
  },
  Mutation: {
    openTableSession: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['open']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Mesa abierta.', async ctx => {
        // Opening a tab starts a new sale (adding to an open tab and charging it have their own rules: SaleGate).
        await LicensingServices.license.assertSale(actorOf(ctx).storeId)

        return await service(ctx).open(input, actorOf(ctx))
      }),
    addTableSessionItems: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['addItems']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Pedido agregado a la cuenta.', async ctx => {
        // Adding to an open tab of a blocked store: only if opened before the cutoff, within the grace.
        const license = await LicensingServices.license.gate(actorOf(ctx).storeId)

        if (license.newSale) {
          const view = await service(ctx).get(input.sessionId, actorOf(ctx))
          const denied = license.openOrder(new Date(view?.session.openedAt ?? NaN))

          if (denied) throw new LicensingError('LICENSE_REQUIRED', denied)
        }

        return await service(ctx).addItems(input, actorOf(ctx))
      }),
    voidTableSessionItem: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['voidItem']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Producto anulado.', ctx => service(ctx).voidItem(input, actorOf(ctx))),
    updateTableSession: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['update']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Cuenta actualizada.', ctx => service(ctx).update(input, actorOf(ctx))),
    requestTableBill: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['requestBill']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Cuenta solicitada.', ctx => service(ctx).requestBill(input, actorOf(ctx))),
    reopenTableSession: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['reopen']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Cuenta reabierta.', ctx => service(ctx).reopen(input, actorOf(ctx))),
    transferTableSession: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['transfer']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Cuenta trasladada.', ctx => service(ctx).transfer(input, actorOf(ctx))),
    joinTables: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['joinTables']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Mesas unificadas.', ctx => service(ctx).joinTables(input, actorOf(ctx))),
    unlinkTable: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['unlinkTable']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Mesa separada del grupo.', ctx => service(ctx).unlinkTable(input, actorOf(ctx))),
    moveTableSessionItems: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['moveItems']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Productos movidos.', async ctx => {
        // Moving to a free table opens a tab (a new sale); the service rejects only that case.
        const { newSale } = await LicensingServices.license.gate(actorOf(ctx).storeId)

        return await service(ctx).moveItems(input, actorOf(ctx), newSale)
      }),
    assignTableSession: async (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['assign']>[0]>, context: GraphQLContext) => {
      // The new handler must be an active member of THIS store whose role can operate tables.
      const storeId = actorOf(context).storeId
      const member = typeof input?.assignee === 'string' ? await resolveMembership(input.assignee.trim(), storeId) : null

      if (!canHandleTables(member)) return { success: false, message: 'El empleado no existe, no está activo en esta tienda o su rol no atiende mesas.', code: 'TABLE_SESSION_INVALID_ASSIGNEE', details: null, session: null }

      return mutate(context, 'Cuenta asignada.', ctx => service(ctx).assign(input, actorOf(ctx)))
    },
    printTableBill: (_: unknown, args: { sessionId: string }, context: GraphQLContext) =>
      print(context, storeId => TableSessionsFactory(storeId).ticket(args.sessionId, 'PRE_BILL', null, actorOf(context)), 'Precuenta enviada a la impresora'),
    printTableOrder: (_: unknown, args: { sessionId: string; orderNumber: number }, context: GraphQLContext) =>
      print(context, storeId => TableSessionsFactory(storeId).ticket(args.sessionId, 'KITCHEN_ORDER', args.orderNumber, actorOf(context)), `Comanda #${args.orderNumber} enviada a la impresora`,
        storeId => TableSessionsFactory(storeId).markOrderPrinted(args.sessionId, args.orderNumber, actorOf(context))),
    repriceTableSession: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['reprice']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Precios de la cuenta actualizados.', ctx => service(ctx).reprice(input, actorOf(ctx))),
    cancelTableSession: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['cancel']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Cuenta cancelada.', ctx => service(ctx).cancel(input, actorOf(ctx), { canApprove: canApprove(ctx) }))
  }
}
