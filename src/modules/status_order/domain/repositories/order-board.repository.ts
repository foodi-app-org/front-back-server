/** Pure domain contract. Financial idStatus is intentionally NOT writable. */
export interface MoveOrderBoardCommand {
  storeId: string
  actorId: string
  pCodeRef: string
  expectedStatusId: string
  toStatusId: string
  /**
   * Manual position in the target column («Orden manual»): the cards shown right above and right
   * below the dropped one. Both absent: by date (a column change resets a manual position).
   */
  abovePCodeRef?: string | null
  belowPCodeRef?: string | null
}

export interface MoveOrderBoardResult {
  pCodeRef: string
  fromStatusId: string
  toStatusId: string
  toStatusName: string
  changed: boolean
  changedAt: string
  /** What `onStageChanged` returned (e.g. the customer notice it recorded). */
  notification?: unknown
}

/** A committed-with-the-move column change, identified by its row in the board history. */
export interface OrderStageChanged {
  pCodeRef: string
  saleNo: number
  partitionKey: string
  moveNo: number
  fromStatusId: string
  toStatusId: string
  toStatusName: string
  /** False when the card goes back to a financial column. */
  operational: boolean
  actorId: string
  atMs: number
}

export type OrderBoardErrorCode =
  | 'INVALID_INPUT' | 'NOT_FOUND' | 'STATUS_NOT_FOUND'
  | 'STATUS_CONFLICT' | 'FORBIDDEN_TRANSITION'
  /** The neighbours of a manual position are no longer in that column or in that order. */
  | 'POSITION_CONFLICT'
  /** The column is set to order by date: its cards cannot be reordered. */
  | 'DATE_ORDERED_COLUMN'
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
