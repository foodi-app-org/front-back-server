import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { pendingOrderProducts } from '@modules/pending_sales/domain/pending-sale'

type Row = Record<string, unknown>

/**
 * Existencia de una tabla del tenant sin provocar errores dentro de la transacción (en Postgres un error
 * la deja abortada). El TransactionPort no expone el dialecto: `table()` devuelve `"schema"."tabla"` en
 * Postgres y `"schema.tabla"` en SQLite.
 */
export const tenantTableExists = async (tx: TransactionPort, name: string): Promise<boolean> => {
  const quoted = tx.table(name)
  const pg = /^"([^"]+)"\."([^"]+)"$/.exec(quoted)
  const rows = pg
    ? await tx.query<Row>('SELECT 1 AS "ok" FROM information_schema.tables WHERE table_schema=:schema AND table_name=:name', { schema: pg[1], name: pg[2] })
    : await tx.query<Row>('SELECT 1 AS "ok" FROM sqlite_master WHERE type=\'table\' AND name=:name', { name: quoted.replace(/^"|"$/g, '') })

  return rows.length > 0
}

/** «N en pedidos» de un producto con control de inventario: lo reservado menos lo apartado por daño o vencimiento. */
export const committedToOrders = (reserved: number, blocked: number): number => Math.max(0, Math.trunc(Number(reserved) || 0) - Math.trunc(Number(blocked) || 0))

/**
 * Unidades de cada producto que están hoy en cuentas de mesa abiertas y en pedidos en espera, leídas de las
 * LÍNEAS (no de las reservas): un producto sin control de inventario no reserva nada, pero quien vende
 * necesita saber igual que ya lo envió. Solo lectura; no interviene en la disponibilidad.
 * SQL plano: agregación que cruza cuentas y líneas dentro de la transacción del llamador; el carrito del
 * pedido en espera se guarda como texto JSON. Acotado por las cuentas abiertas, no por el catálogo.
 * @param tx - Transacción del llamador.
 * @param storeId - Comercio.
 * @param pIds - Solo estos productos (ausente = todos).
 * @returns Unidades por `pId` (sin entrada = 0).
 */
export const loadOpenOrderUnits = async (tx: TransactionPort, storeId: string, pIds?: readonly string[]): Promise<Map<string, number>> => {
  const units = new Map<string, number>()

  if (pIds !== undefined && pIds.length === 0) return units
  const wanted = pIds === undefined ? null : new Set(pIds)

  if (await tenantTableExists(tx, 'table_session_items') && await tenantTableExists(tx, 'table_sessions')) {
    const params: Record<string, unknown> = { store: storeId }
    const only = pIds === undefined ? '' : `AND i."pId" IN (${pIds.map((id, index) => { params[`p${index}`] = id

 return `:p${index}` }).join(',')})`
    const rows = await tx.query<Row>(`SELECT i."pId",SUM(i."quantity") AS "units" FROM ${tx.table('table_session_items')} AS i
      JOIN ${tx.table('table_sessions')} AS s ON s."sessionId"=i."sessionId"
      WHERE i."idStore"=:store AND i."status"='ACTIVE' AND s."status" IN ('OPEN','PAYMENT_PENDING') ${only} GROUP BY i."pId"`, params)

    for (const row of rows) units.set(String(row.pId), Number(row.units ?? 0))
  }
  if (await tenantTableExists(tx, 'pending_sales')) {
    const orders = await tx.query<Row>(`SELECT "snapshot" FROM ${tx.table('pending_sales')}
      WHERE "idStore"=:store AND "status" IN ('PENDING','IN_PROGRESS')`, { store: storeId })

    for (const order of orders) {
      for (const [pId, quantity] of pendingOrderProducts(order.snapshot)) {
        if (wanted === null || wanted.has(pId)) units.set(pId, (units.get(pId) ?? 0) + quantity)
      }
    }
  }

  return units
}
