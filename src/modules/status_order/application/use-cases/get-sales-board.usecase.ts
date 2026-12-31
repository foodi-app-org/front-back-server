import { DateTime } from 'luxon'

import {
  SALE_BOARD_MAX_PAGE_SIZE, SALE_BOARD_MAX_PAGES, type SaleBoardCount, type SaleBoardFilter, type SaleBoardPage,
  type SaleBoardPageRequest, type SaleBoardScope, type SaleBoardSort, type SaleRefundMark
} from '../../domain/sales-board'

/** Reads the board needs (sql-board reader in infrastructure). */
export interface SalesBoardReader {
  refundedReferences (filter: SaleBoardFilter): Promise<string[]>
  count (scope: SaleBoardScope): Promise<{ columns: SaleBoardCount[], unclassified: SaleBoardCount }>
  page (scope: SaleBoardScope, counts: ReadonlyMap<string, number>, request: SaleBoardPageRequest & { sort: SaleBoardSort, pageSize: number }): Promise<SaleBoardPage>
}

export interface SalesBoardDeps {
  reader: SalesBoardReader
  /** Board column ids in display order (status columns + REFUNDED and CORRECTED), as getOrderBoardColumns builds them. */
  columns (): Promise<string[]>
  /** Columns ordered by date even in the MANUAL order (stage setting). Absent: none. */
  dateOrderColumns? (): Promise<string[]>
  /** Settled refund facts of the given sales (sales module: settleSale). */
  refundMarks (references: readonly string[]): Promise<SaleRefundMark[]>
  /** IANA zone of the store: day edges of the range are taken there. */
  timezone (): Promise<string>
}

export interface SalesBoardInput {
  fromDate: string
  toDate: string
  search?: string | null
  channel?: number | null
  tableId?: string | null
  sort?: SaleBoardSort | null
  pageSize?: number | null
  pages: ReadonlyArray<{ columnIds?: readonly string[] | null, page?: number | null }>
}

export interface SalesBoardResult {
  counts: SaleBoardCount[]
  unclassified: SaleBoardCount
  pages: SaleBoardPage[]
}

export const SALES_BOARD_DEFAULT_PAGE_SIZE = 20

export class SalesBoardError extends Error {
  constructor (readonly code: 'DATE_RANGE_REQUIRED' | 'INVALID_DATE_RANGE' | 'INVALID_DATE_RANGE_ORDER' | 'DATE_TIMEZONE_REQUIRED' | 'INVALID_PAGE_SIZE' | 'INVALID_PAGE' | 'TOO_MANY_PAGES') {
    super(code)
  }
}

const hasTimezone = (value: string): boolean => /(Z|[+-]\d{2}:\d{2})$/i.test(value)

/**
 * Range of the board in the store's zone: from the start of the first day to the end of the last
 * one (inclusive, ms). Both dates are required: the board never reads an unbounded history.
 */
export function boardRange (fromDate: string, toDate: string, zone: string): { fromMs: number, toMs: number } {
  const from = fromDate?.trim(); const to = toDate?.trim()

  if (!from || !to) throw new SalesBoardError('DATE_RANGE_REQUIRED')
  if (!hasTimezone(from) || !hasTimezone(to)) throw new SalesBoardError('DATE_TIMEZONE_REQUIRED')
  const start = DateTime.fromISO(from, { setZone: true }).setZone(zone)
  const end = DateTime.fromISO(to, { setZone: true }).setZone(zone)

  if (!start.isValid || !end.isValid) throw new SalesBoardError('INVALID_DATE_RANGE')
  if (start.toMillis() > end.toMillis()) throw new SalesBoardError('INVALID_DATE_RANGE_ORDER')

  return { fromMs: start.startOf('day').toMillis(), toMs: end.endOf('day').toMillis() }
}

/**
 * Orders board, paged in SQL: exact counts per column for the filters and one page per requested
 * set of columns (one column per board column, or several for the list layout). Memory is bounded
 * by the page size and the refunds of the range, never by the number of sales.
 */
export class GetSalesBoardUseCase {
  constructor (private readonly deps: SalesBoardDeps) {}

  async execute (input: SalesBoardInput): Promise<SalesBoardResult> {
    const pageSize = input.pageSize ?? SALES_BOARD_DEFAULT_PAGE_SIZE

    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > SALE_BOARD_MAX_PAGE_SIZE) throw new SalesBoardError('INVALID_PAGE_SIZE')
    if (input.pages.length > SALE_BOARD_MAX_PAGES) throw new SalesBoardError('TOO_MANY_PAGES')
    for (const page of input.pages) {
      if (page.page !== undefined && page.page !== null && (!Number.isInteger(page.page) || page.page < 1)) throw new SalesBoardError('INVALID_PAGE')
    }
    const range = boardRange(input.fromDate, input.toDate, await this.deps.timezone())
    const filter: SaleBoardFilter = {
      ...range,
      search: input.search?.trim() || undefined,
      channel: input.channel ?? undefined,
      tableId: input.tableId?.trim() || undefined
    }
    const columns = await this.deps.columns()
    const marks = await this.deps.refundMarks(await this.deps.reader.refundedReferences(filter))
    const dateOrder = await this.deps.dateOrderColumns?.()
    const scope: SaleBoardScope = { filter, columns, marks, ...(dateOrder?.length ? { dateOrderColumns: new Set(dateOrder) } : {}) }
    const { columns: counts, unclassified } = await this.deps.reader.count(scope)
    const byColumn = new Map([...counts, unclassified].map(c => [c.columnId, c.count]))
    const sort = input.sort ?? 'NEWEST'
    // Pages are read one after the other: a single SQLite connection gains nothing from parallel reads.
    const pages: SaleBoardPage[] = []

    for (const page of input.pages) {
      pages.push(await this.deps.reader.page(scope, byColumn, { columnIds: page.columnIds ?? [], page: page.page ?? 1, sort, pageSize }))
    }

    return { counts, unclassified, pages }
  }
}
