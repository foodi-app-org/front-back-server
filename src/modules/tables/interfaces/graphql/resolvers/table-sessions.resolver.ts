import { CashError, signedDecimal } from '@modules/cash_management/domain/services/cash-money'
import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import type { GraphQLContext } from '@shared/types/context'
import { LogDanger } from '@shared/utils/logger.utils'

import type { FloorEntry, SessionView } from '../../../application/table-sessions.service'
import { TableSessionError } from '../../../domain/table-session'
import { TableSessionsFactory } from '../../../main/factories/table-sessions.factory'
import { printTableTicket } from '../../../infrastructure/print/table-ticket.printer'

const print = async (context: GraphQLContext, build: (storeId: string) => Promise<Parameters<typeof printTableTicket>[1]>, done: string) => {
  try {
    const { storeId } = actorOf(context)
    const printed = await printTableTicket(storeId, await build(storeId))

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

export const sessionToGraphQL = ({ session, items, totals }: SessionView) => ({
  ...session,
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

const floorToGraphQL = ({ table, status, session }: FloorEntry) => ({
  ...table,
  status,
  session: session ? sessionToGraphQL(session) : null
})

/** The store comes ONLY from the authenticated session; the actor is recorded on every write. */
const actorOf = (context: GraphQLContext) => {
  const actor = sessionActor(context)

  return { id: actor.id, storeId: actor.storeId }
}

const canApprove = (context: GraphQLContext): boolean => {
  const access = context.access
  // Grants of ANOTHER store never apply (the store comes from the session).
  if (!access || access.idStore !== actorOf(context).storeId) return false

  return access.isOwner || ((access.permissions as Record<string, string[]>)?.tables ?? []).includes('approve')
}

type Write = (context: GraphQLContext) => Promise<SessionView>

const mutate = async (context: GraphQLContext, message: string, write: Write) => {
  try {
    return { success: true, message, code: null, session: sessionToGraphQL(await write(context)) }
  } catch (error) {
    if (error instanceof TableSessionError) {
      return { success: false, message: error.message, code: error.code, details: error.details, session: null }
    }
    if (error instanceof CashError) {
      return { success: false, message: error.message, code: error.code, session: null }
    }
    LogDanger(`table session mutation failed: ${error instanceof Error ? error.message : String(error)}`)

    return { success: false, message: 'No fue posible actualizar la mesa. Intenta de nuevo.', code: 'INTERNAL_ERROR', session: null }
  }
}

type Input<T> = { input: T }
const service = (context: GraphQLContext) => TableSessionsFactory(actorOf(context).storeId)

export const tableSessionsResolvers = {
  Query: {
    tableFloor: async (_: unknown, __: unknown, context: GraphQLContext) => (await service(context).floor()).map(floorToGraphQL),
    tableSession: async (_: unknown, args: { sessionId: string }, context: GraphQLContext) => {
      const view = await service(context).get(args.sessionId)

      return view ? sessionToGraphQL(view) : null
    },
    tableSessionHistory: async (_: unknown, args: { tableId?: string | null; limit?: number | null }, context: GraphQLContext) =>
      (await service(context).history(args.tableId ?? null, args.limit ?? 20)).map(sessionToGraphQL)
  },
  Mutation: {
    openTableSession: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['open']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Mesa abierta.', ctx => service(ctx).open(input, actorOf(ctx))),
    addTableSessionItems: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['addItems']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Pedido agregado a la cuenta.', ctx => service(ctx).addItems(input, actorOf(ctx))),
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
    printTableBill: (_: unknown, args: { sessionId: string }, context: GraphQLContext) =>
      print(context, storeId => TableSessionsFactory(storeId).ticket(args.sessionId, 'PRE_BILL'), 'Precuenta enviada a la impresora'),
    printTableOrder: (_: unknown, args: { sessionId: string; orderNumber: number }, context: GraphQLContext) =>
      print(context, storeId => TableSessionsFactory(storeId).ticket(args.sessionId, 'KITCHEN_ORDER', args.orderNumber), `Comanda #${args.orderNumber} enviada a la impresora`),
    repriceTableSession: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['reprice']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Precios de la cuenta actualizados.', ctx => service(ctx).reprice(input, actorOf(ctx))),
    cancelTableSession: (_: unknown, { input }: Input<Parameters<ReturnType<typeof TableSessionsFactory>['cancel']>[0]>, context: GraphQLContext) =>
      mutate(context, 'Cuenta cancelada.', ctx => service(ctx).cancel(input, actorOf(ctx), { canApprove: canApprove(ctx) }))
  }
}
