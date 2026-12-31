/** Orders board, paged (see application/use-cases/get-sales-board.usecase.ts). */

export const UNCLASSIFIED_BOARD_COLUMN = '__unclassified__'
export const SALE_BOARD_MAX_PAGE_SIZE = 100
export const SALE_BOARD_MAX_PAGES = 32

/** MANUAL: the position people gave each card (order-board-rank.ts); unplaced cards by date. */
export type SaleBoardSort = 'MANUAL' | 'NEWEST' | 'OLDEST' | 'AMOUNT_DESC' | 'AMOUNT_ASC'

export interface SaleBoardFilter {
  fromMs: number
  /** Inclusive upper bound. */
  toMs: number
  search?: string
  channel?: number
  tableId?: string
}

/** Refund facts of one sale, as settled by the sales module (settleSale). */
export interface SaleRefundMark {
  saleId: string
  fullyRefunded: boolean
  /** Replaced by a content correction (its full refund is internal). */
  corrected?: boolean
  refundPending: boolean
  confirmedRefundMinor: bigint
}

export interface SaleBoardScope {
  filter: SaleBoardFilter
  /** Board column ids in display order (status columns, REFUNDED and CORRECTED). */
  columns: readonly string[]
  marks: readonly SaleRefundMark[]
  /** Columns configured to order by date: MANUAL reads them NEWEST. */
  dateOrderColumns?: ReadonlySet<string>
}

export interface SaleBoardCount { columnId: string, count: number, refundPending: number }

export interface SaleBoardPageRequest { columnIds: readonly string[], page: number }

export interface SaleBoardPagination { totalRecords: number, totalPages: number, currentPage: number, pageSize: number }

export interface SaleBoardPage {
  /** Columns the page walks, in board order. */
  columnIds: string[]
  pagination: SaleBoardPagination
  rows: Array<Record<string, unknown>>
}
