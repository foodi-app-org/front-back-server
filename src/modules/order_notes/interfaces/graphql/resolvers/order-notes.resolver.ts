import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import type { GraphQLContext } from '@shared/types/context'

import { AddOrderNoteUseCase, ListOrderNotesUseCase } from '../../../application/order-notes.usecases'
import { OrderNoteError } from '../../../domain/order-note'
import { SequelizeOrderNoteRepository } from '../../../infrastructure/repositories/sequelize-order-note.repository'

const authorName = async (userId: string): Promise<string> => {
  const user = await models.User.schema('public').findOne({
    where: { id: userId }, attributes: ['name', 'lastName', 'email'], raw: true
  }) as unknown as { name?: string | null, lastName?: string | null, email?: string | null } | null
  const full = [user?.name, user?.lastName].filter(Boolean).join(' ').trim()

  return (full || user?.email || 'Usuario').slice(0, 160)
}

export const orderNotesResolvers = {
  Query: {
    getOrderNotes: async (_: unknown, args: { pCodeRef: string }, context: GraphQLContext) => {
      const { storeId } = sessionActor(context)

      try {
        const notes = await new ListOrderNotesUseCase(new SequelizeOrderNoteRepository(storeId)).execute(args.pCodeRef)

        return { success: true, message: null, code: null, notes }
      } catch (error) {
        if (error instanceof OrderNoteError) return { success: false, message: error.message, code: error.code, notes: [] }
        throw error
      }
    }
  },
  Mutation: {
    addOrderNote: async (_: unknown, args: { pCodeRef: string, body: string, requestId: string }, context: GraphQLContext) => {
      const actor = sessionActor(context)

      try {
        const note = await new AddOrderNoteUseCase(new SequelizeOrderNoteRepository(actor.storeId))
          .execute(args, { id: actor.id, name: await authorName(actor.id) })

        return { success: true, message: 'Nota guardada.', code: null, note }
      } catch (error) {
        if (error instanceof OrderNoteError) return { success: false, message: error.message, code: error.code, note: null }
        throw error
      }
    }
  }
}
