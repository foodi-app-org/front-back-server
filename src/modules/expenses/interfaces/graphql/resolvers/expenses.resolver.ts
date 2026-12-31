import { permission, sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { PurchaseError } from '@modules/purchases/domain/purchase-order'
import type { GraphQLContext } from '@shared/types/context'

import { ExpenseError, type ExpenseInput } from '../../../domain/expense'
import {
  type ExpensePage, type ExpensePaymentInput, type ExpenseSummary, type ExpenseView, SequelizeExpenseRepository
} from '../../../infrastructure/repositories/sequelize-expense.repository'

const repo = (storeId: string) => new SequelizeExpenseRepository(storeId)

/** Errores de negocio → payload con código; el resto sube como error del servidor. */
async function guard<T extends object> (empty: T, run: () => Promise<T>): Promise<T & { success: boolean, message: string | null, code: string | null }> {
  try {
    return { success: true, message: null, code: null, ...(await run()) }
  } catch (error) {
    if (error instanceof ExpenseError || error instanceof PurchaseError) return { ...empty, success: false, message: error.message, code: error.code }
    throw error
  }
}
const noExpense = { expense: null as ExpenseView | null }

export const expensesResolvers = {
  Query: {
    expenseCategories: async (_: unknown, _args: unknown, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await guard({ categories: [] as Array<{ key: string, label: string, description: string }> }, async () => ({
        categories: repo(storeId).categories().map(({ key, label, description }) => ({ key, label, description }))
      }))
    },
    expenses: async (_: unknown, args: { from?: string, to?: string, categoryKey?: string, thirdPartyId?: string, status?: string, limit?: number, offset?: number }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await guard({ page: null as ExpensePage | null }, async () => ({ page: await repo(storeId).list(args) }))
    },
    expense: async (_: unknown, args: { id: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await guard(noExpense, async () => ({ expense: await repo(storeId).get(args.id) }))
    },
    expenseSummary: async (_: unknown, args: { from: string, to: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      return await guard({ summary: null as ExpenseSummary | null }, async () => ({ summary: await repo(storeId).summary(args.from, args.to) }))
    }
  },
  Mutation: {
    registerExpense: async (_: unknown, args: { idempotencyKey: string, input: ExpenseInput }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      // Pagado con efectivo de la caja: mismo permiso que un retiro escrito a mano.
      if (args.input.paymentMode === 'CASH' && !permission(actor, 'spend')) {
        return { ...noExpense, success: false, code: 'FORBIDDEN', message: 'Tu rol no puede pagar gastos con dinero de la caja' }
      }

      return await guard(noExpense, async () => ({ expense: await repo(actor.storeId).register(args.input, args.idempotencyKey, actor.id) }))
    },
    payExpense: async (_: unknown, args: { idempotencyKey: string, expenseId: string, input: ExpensePaymentInput }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await guard(noExpense, async () => ({ expense: await repo(actor.storeId).pay(args.expenseId, args.input, args.idempotencyKey, actor.id) }))
    },
    voidExpense: async (_: unknown, args: { id: string, reason: string, returnSessionId?: string | null, paymentId?: string | null }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      return await guard({ ...noExpense, cashReturned: null as boolean | null }, async () => ({
        ...(args.paymentId
          ? await repo(actor.storeId).voidPayment(args.id, args.paymentId, args.reason, actor.id, args.returnSessionId)
          : await repo(actor.storeId).void(args.id, args.reason, actor.id, args.returnSessionId))
      }))
    }
  }
}
