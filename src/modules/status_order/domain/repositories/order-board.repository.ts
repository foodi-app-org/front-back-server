/** Pure domain contract. Financial idStatus is intentionally NOT writable. */
export interface MoveOrderBoardCommand {
  storeId: string
  actorId: string
  pCodeRef: string
  expectedStatusId: string
  toStatusId: string
}

export interface MoveOrderBoardResult {
  pCodeRef: string
  fromStatusId: string
  toStatusId: string
  toStatusName: string
  changed: boolean
  changedAt: string
}

export type OrderBoardErrorCode =
  | 'INVALID_INPUT' | 'NOT_FOUND' | 'STATUS_NOT_FOUND'
  | 'STATUS_CONFLICT' | 'FORBIDDEN_TRANSITION'
  /** Rejecting a COLLECTED sale: the client must run the paid cancellation (refund) flow. */
  | 'REQUIRES_PAID_CANCELLATION'
  /** Rejecting an order without collection: the client must run the unpaid cancellation flow. */
  | 'REQUIRES_UNPAID_CANCELLATION'
  /** The sale was fully refunded: it lives in the derived REFUNDED column and does not move. */
  | 'SALE_REFUNDED'
  /** Store workflow: the current internal status is final. */
  | 'WORKFLOW_STATUS_LOCKED'
  /** Store workflow: this internal transition is not defined. */
  | 'WORKFLOW_TRANSITION_NOT_ALLOWED'

export class OrderBoardError extends Error {
  constructor(public readonly code: OrderBoardErrorCode, message: string) {
    super(message)
    this.name = 'OrderBoardError'
  }
}

export interface OrderBoardRepository {
  move(command: MoveOrderBoardCommand): Promise<MoveOrderBoardResult>
}
