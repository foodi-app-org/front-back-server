import { OrderBoardError } from '../repositories/order-board.repository'

export const ORDER_STATE_CONCLUDED = 4
export const ORDER_STATE_REJECTED = 5

/** Derived column for sales fully refunded to the customer (not an order_status_types row). */
export const REFUNDED_BOARD_COLUMN = 'REFUNDED'
/** Versions replaced by a content correction. Their full refund is internal: they are neither orders nor customer refunds. */
export const CORRECTED_BOARD_COLUMN = 'CORRECTED'
/** Columns filled from the settlement, never by an operational position. */
export const DERIVED_BOARD_COLUMNS: readonly string[] = [REFUNDED_BOARD_COLUMN, CORRECTED_BOARD_COLUMN]

/**
 * Only operational movement. Never use drag & drop to settle/refund money.
 * CONCLUIDA (state 4) and RECHAZADA (state 5) carry money consequences, so
 * entering them by drag is refused with a code that tells the client which
 * authorized flow to run instead. Other columns are internal to the store.
 */
export function assertBoardTransitionAllowed(
  financialStatusId: string,
  financialStatusState: number | undefined,
  targetStatusId: string,
  targetStatusState: number,
  fullyRefunded = false
): void {
  if (fullyRefunded) {
    throw new OrderBoardError('SALE_REFUNDED', 'Esta venta fue devuelta por completo; su historial no se modifica desde el tablero.')
  }
  if (financialStatusState === ORDER_STATE_REJECTED) {
    throw new OrderBoardError('FORBIDDEN_TRANSITION', 'Una orden rechazada requiere el proceso formal para reabrirla.')
  }
  if (targetStatusState === ORDER_STATE_REJECTED) {
    if (financialStatusState === ORDER_STATE_CONCLUDED) {
      throw new OrderBoardError('REQUIRES_PAID_CANCELLATION',
        'Esta venta ya fue cobrada. Para rechazarla hay que cancelarla y devolver el dinero.')
    }
    throw new OrderBoardError('REQUIRES_UNPAID_CANCELLATION',
      'Para rechazar este pedido indica el motivo; se registrará como cancelado sin cobro.')
  }
  if (targetStatusState === ORDER_STATE_CONCLUDED && financialStatusId !== targetStatusId) {
    throw new OrderBoardError('FORBIDDEN_TRANSITION', 'No es posible concluir una venta sin la operación financiera correspondiente.')
  }
}

/**
 * Column where an order is shown. The backend decides it: fully refunded sales go to
 * the derived REFUNDED column (CORRECTED when a correction replaced them); the rest use their operational position or status.
 */
export function boardColumnOf(order: { idStatus?: string | null; boardStatusId?: string | null }, fullyRefunded: boolean, corrected = false): string | null {
  if (fullyRefunded) return corrected ? CORRECTED_BOARD_COLUMN : REFUNDED_BOARD_COLUMN

  return order.boardStatusId ?? order.idStatus ?? null
}

export type BoardStatusRow = {
  idStatus: string; name: string; description?: string | null
  color?: string | null; backgroundColor?: string | null; state: number; priority?: number | null
  boardSort?: string | null
}
/** MANUAL: people place the cards (unplaced ones by date); DATE: always newest first, no reordering. */
export type BoardSortMode = 'MANUAL' | 'DATE'
export const BOARD_SORT_MODES: readonly BoardSortMode[] = ['MANUAL', 'DATE']
export const boardSortOf = (value: string | null | undefined): BoardSortMode => value === 'DATE' ? 'DATE' : 'MANUAL'
export type BoardColumn = {
  id: string; kind: 'STATUS' | 'DERIVED'; title: string; description: string | null
  color: string | null; backgroundColor: string | null; tone: string | null; state: number | null
  acceptsDrop: boolean; itemsDraggable: boolean
  /** FINANCIAL columns move money and accounting; INTERNAL ones are the store's own flow. */
  category: 'FINANCIAL' | 'INTERNAL'
  /** Final in the store workflow: cards cannot leave it by drag. */
  locked: boolean
  /** Internal columns reachable from this one; null when the workflow is off (any). */
  allowedTargets: string[] | null
  /** Order of the column's cards (configurable per stage; derived columns by date). */
  sortMode: BoardSortMode
}

/** Workflow facts the board needs; provided by the order_workflow module. */
export type BoardWorkflow = { enabled: boolean; lockedStatusIds: readonly string[]; transitions: ReadonlyArray<{ fromStatusId: string; toStatusId: string }> }

/**
 * Board columns in display order. Status columns come from order_status_types;
 * the REFUNDED and CORRECTED columns are derived and placed right after CONCLUIDA. Rules are
 * decided here so every client renders the same board.
 */
export function buildBoardColumns (statuses: readonly BoardStatusRow[], workflow?: BoardWorkflow): BoardColumn[] {
  // Internal statuses first (store order), then the financial ones in their fixed order.
  const financialRank = (state: number) => state === ORDER_STATE_CONCLUDED ? 1 : state === ORDER_STATE_REJECTED ? 2 : 0
  const ordered = [...statuses].sort((a, b) => financialRank(a.state) - financialRank(b.state) ||
    (a.priority ?? a.state) - (b.priority ?? b.state))
  const columns: BoardColumn[] = ordered.map(s => {
    const financial = s.state === ORDER_STATE_CONCLUDED || s.state === ORDER_STATE_REJECTED
    const locked = !financial && workflow?.enabled === true && workflow.lockedStatusIds.includes(s.idStatus)

    return {
      id: s.idStatus, kind: 'STATUS', title: s.name, description: s.description ?? null,
      color: s.color ?? null, backgroundColor: s.backgroundColor ?? null, tone: null, state: s.state,
      acceptsDrop: true,
      // Rejected orders reopen only through their formal process. A locked (final) internal status
      // still lets the card go to a FINANCIAL column (cancel / conclude): only internal exits are closed,
      // which allowedTargets=[] tells the client and the backend enforces.
      itemsDraggable: s.state !== ORDER_STATE_REJECTED,
      category: financial ? 'FINANCIAL' : 'INTERNAL',
      locked,
      allowedTargets: financial || workflow?.enabled !== true
        ? null
        : locked ? [] : workflow.transitions.filter(t => t.fromStatusId === s.idStatus).map(t => t.toStatusId),
      sortMode: boardSortOf(s.boardSort)
    }
  })
  const concluded = columns.findIndex(c => c.state === ORDER_STATE_CONCLUDED)

  columns.splice(concluded >= 0 ? concluded + 1 : columns.length, 0, {
    id: REFUNDED_BOARD_COLUMN, kind: 'DERIVED', title: 'DEVUELTAS',
    description: 'Reembolsadas por completo. Conservan su estado original y no cuentan como ventas.',
    color: null, backgroundColor: null, tone: 'danger', state: null, acceptsDrop: false, itemsDraggable: false,
    category: 'FINANCIAL', locked: true, allowedTargets: [], sortMode: 'DATE'
  }, {
    id: CORRECTED_BOARD_COLUMN, kind: 'DERIVED', title: 'CORREGIDAS',
    description: 'Versiones reemplazadas al corregir una venta. La venta real es la versión nueva: estas no cuentan como órdenes ni como devoluciones.',
    color: null, backgroundColor: null, tone: 'neutral', state: null, acceptsDrop: false, itemsDraggable: false,
    category: 'FINANCIAL', locked: true, allowedTargets: [], sortMode: 'DATE'
  })

  return columns
}
