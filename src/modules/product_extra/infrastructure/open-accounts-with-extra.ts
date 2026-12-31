import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { reservationLines } from '@modules/pending_sales/domain/pending-sale'

type Row = Record<string, unknown>

const carries = (raw: unknown, exPid: string): boolean => {
  try {
    const extras = JSON.parse(String(raw ?? '[]')) as unknown

    return Array.isArray(extras) && extras.some(extra => String((extra as { exPid?: unknown } | null)?.exPid) === exPid)
  } catch { return false }
}
/** Pedidos en espera con alguna línea que cumpla. Uno ilegible no se puede cobrar: no retiene nada. */
const pendingWith = async (tx: TransactionPort, storeId: string, id: string, matches: (line: ReturnType<typeof reservationLines>[number]) => boolean): Promise<number> => {
  const pending = await tx.query<Row>(`SELECT "snapshot" FROM ${tx.table('pending_sales')}
    WHERE "idStore"=:store AND "status" IN ('PENDING','IN_PROGRESS') AND "snapshot" LIKE :like`, { store: storeId, like: `%${id}%` })

  return pending.filter(order => {
    try { return reservationLines(String(order.snapshot ?? '')).some(matches) } catch { return false }
  }).length
}

/** Cuentas de mesa y pedidos en espera con una línea del producto, tenga o no control de inventario. SQL plano: ver abajo. */
export const openAccountsWithProduct = async (tx: TransactionPort, storeId: string, pId: string): Promise<{ tabs: number, orders: number }> => {
  const items = await tx.query<Row>(`SELECT DISTINCT i."sessionId" FROM ${tx.table('table_session_items')} i JOIN ${tx.table('table_sessions')} s ON s."sessionId"=i."sessionId"
    WHERE i."idStore"=:store AND i."status"='ACTIVE' AND s."status" IN ('OPEN','PAYMENT_PENDING') AND i."pId"=:pId`, { store: storeId, pId })

  return { tabs: items.length, orders: await pendingWith(tx, storeId, pId, line => line.pId === pId) }
}

/** «2 cuentas abiertas y 1 pedido en espera». */
export const openAccountsText = ({ tabs, orders }: { tabs: number, orders: number }): string =>
  [tabs > 0 && `${tabs} ${tabs === 1 ? 'cuenta abierta' : 'cuentas abiertas'}`, orders > 0 && `${orders} ${orders === 1 ? 'pedido en espera' : 'pedidos en espera'}`].filter(Boolean).join(' y ')

/**
 * Cuentas de mesa y pedidos en espera que llevan el complemento, tenga o no control de inventario (sin él no hay
 * reserva que consultar). SQL plano: cruza cuentas y líneas dentro de la transacción del llamador; los complementos
 * de la línea y del pedido se guardan como texto JSON.
 */
export const openAccountsWithExtra = async (tx: TransactionPort, storeId: string, exPid: string): Promise<{ tabs: number, orders: number }> => {
  const items = await tx.query<Row>(`SELECT i."sessionId",i."extras" FROM ${tx.table('table_session_items')} i JOIN ${tx.table('table_sessions')} s ON s."sessionId"=i."sessionId"
    WHERE i."idStore"=:store AND i."status"='ACTIVE' AND s."status" IN ('OPEN','PAYMENT_PENDING') AND i."extras" LIKE :like`, { store: storeId, like: `%${exPid}%` })

  return {
    tabs: new Set(items.filter(item => carries(item.extras, exPid)).map(item => String(item.sessionId))).size,
    orders: await pendingWith(tx, storeId, exPid, line => line.extras.some(extra => extra.exPid === exPid))
  }
}
