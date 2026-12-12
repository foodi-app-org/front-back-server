import {
  normalizeNoteBody, normalizeOrderRef, normalizeRequestId,
  type OrderNote, type OrderNoteRepository
} from '../domain/order-note'

export class ListOrderNotesUseCase {
  constructor (private readonly notes: OrderNoteRepository) {}

  async execute (pCodeRef: unknown): Promise<OrderNote[]> {
    return await this.notes.list(normalizeOrderRef(pCodeRef))
  }
}

export interface AddOrderNoteInput { pCodeRef: unknown, body: unknown, requestId: unknown }
export interface NoteAuthor { id: string, name: string }

export class AddOrderNoteUseCase {
  constructor (private readonly notes: OrderNoteRepository) {}

  async execute (input: AddOrderNoteInput, author: NoteAuthor): Promise<OrderNote> {
    return await this.notes.add({
      pCodeRef: normalizeOrderRef(input.pCodeRef),
      body: normalizeNoteBody(input.body),
      requestId: normalizeRequestId(input.requestId),
      authorId: author.id,
      authorName: author.name
    })
  }
}
