export const ORDER_NOTE_MAX_LENGTH = 240

export type OrderNoteErrorCode = 'ORDER_NOTE_EMPTY' | 'ORDER_NOTE_TOO_LONG' | 'ORDER_NOTE_ORDER_NOT_FOUND' | 'ORDER_NOTE_INVALID_REQUEST'

export class OrderNoteError extends Error {
  constructor (readonly code: OrderNoteErrorCode, message: string) {
    super(message)
    this.name = 'OrderNoteError'
  }
}

export interface OrderNote {
  id: string
  pCodeRef: string
  body: string
  authorId: string
  authorName: string
  createdAt: string
}

export interface NewOrderNote {
  pCodeRef: string
  body: string
  authorId: string
  authorName: string
  /** Client-generated key: a repeated submit returns the same note instead of a duplicate. */
  requestId: string
}

export interface OrderNoteRepository {
  list (pCodeRef: string): Promise<OrderNote[]>
  /** Appends the note; throws ORDER_NOTE_ORDER_NOT_FOUND when the sale does not exist in the tenant. */
  add (note: NewOrderNote): Promise<OrderNote>
}

export const normalizeNoteBody = (raw: unknown): string => {
  const body = typeof raw === 'string' ? raw.replace(/\r\n/g, '\n').trim() : ''

  if (!body) throw new OrderNoteError('ORDER_NOTE_EMPTY', 'Escribe la nota antes de guardarla.')
  if ([...body].length > ORDER_NOTE_MAX_LENGTH) {
    throw new OrderNoteError('ORDER_NOTE_TOO_LONG', `La nota admite máximo ${ORDER_NOTE_MAX_LENGTH} caracteres.`)
  }

  return body
}

export const normalizeRequestId = (raw: unknown): string => {
  const value = typeof raw === 'string' ? raw.trim() : ''

  if (!/^[A-Za-z0-9_-]{8,64}$/.test(value)) throw new OrderNoteError('ORDER_NOTE_INVALID_REQUEST', 'La solicitud no es válida.')

  return value
}

export const normalizeOrderRef = (raw: unknown): string => {
  const value = typeof raw === 'string' ? raw.trim() : ''

  if (!value || value.length > 100) throw new OrderNoteError('ORDER_NOTE_ORDER_NOT_FOUND', 'No encontramos el pedido.')

  return value
}
