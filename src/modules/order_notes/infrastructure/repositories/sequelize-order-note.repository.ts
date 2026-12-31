import { randomUUID } from 'node:crypto'

import type { CashRepository } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'

import {
 type NewOrderNote, type OrderNote, OrderNoteError, type OrderNoteRepository
} from '../../domain/order-note'

interface Row { id: string, pCodeRef: string, body: string, authorId: string, authorName: string, createdAt: Date | string, requestId?: string }

const toNote = (row: Row): OrderNote => ({
  id: row.id,
  pCodeRef: row.pCodeRef,
  body: row.body,
  authorId: row.authorId,
  authorName: row.authorName,
  createdAt: new Date(row.createdAt).toISOString()
})
const COLUMNS = '"id","pCodeRef","body","authorId","authorName","createdAt","requestId"'

export class SequelizeOrderNoteRepository implements OrderNoteRepository {
  private readonly cash: CashRepository

  constructor (readonly storeId: string, cash?: CashRepository) {
    this.cash = cash ?? new SequelizeCashRepository(storeId)
  }

  async list (pCodeRef: string): Promise<OrderNote[]> {
    return await this.cash.transaction(async tx => {
      const rows = await tx.query<Row>(
        `SELECT ${COLUMNS} FROM ${tx.table('order_notes')} WHERE "pCodeRef" = :pCodeRef
          ORDER BY "createdAt" DESC, "id" DESC LIMIT 200`, { pCodeRef })

      return rows.map(toNote)
    })
  }

  async add (note: NewOrderNote): Promise<OrderNote> {
    return await this.cash.transaction(async tx => {
      const [existing] = await tx.query<Row>(
        `SELECT ${COLUMNS} FROM ${tx.table('order_notes')} WHERE "requestId" = :requestId`, { requestId: note.requestId })

      if (existing) {
        // Same key, other order or author: not a retry of this note.
        if (existing.pCodeRef !== note.pCodeRef || existing.authorId !== note.authorId) {
          throw new OrderNoteError('ORDER_NOTE_INVALID_REQUEST', 'La solicitud no es válida.')
        }

        return toNote(existing)
      }
      const [sale] = await tx.query<{ pCodeRef: string }>(
        `SELECT "pCodeRef" FROM ${tx.table('sale_index')} WHERE "pCodeRef" = :pCodeRef`, { pCodeRef: note.pCodeRef })

      if (!sale) throw new OrderNoteError('ORDER_NOTE_ORDER_NOT_FOUND', 'No encontramos el pedido.')
      const row: Row = {
        id: randomUUID(), pCodeRef: note.pCodeRef, body: note.body, authorId: note.authorId,
        authorName: note.authorName, createdAt: new Date().toISOString(), requestId: note.requestId
      }

      await tx.exec(
        `INSERT INTO ${tx.table('order_notes')} (${COLUMNS}) VALUES (:id,:pCodeRef,:body,:authorId,:authorName,:createdAt,:requestId)`, { ...row })

      return toNote(row)
    })
  }
}
