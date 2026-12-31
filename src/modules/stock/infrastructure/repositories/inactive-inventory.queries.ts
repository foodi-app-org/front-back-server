import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'
import { formatMinor } from 'exact-cart-totals'
import { QueryTypes, type Transaction } from 'sequelize'

import { tableHasColumns } from '../stock-history-source'

type Row = Record<string, unknown>

const DISABLED = 0
const ACTIVE = 1

/** Existencias y valor en libros (1435) que conserva un producto y sus extras activos. */
export interface HeldInventory {
  /** Unidades con control de inventario: lo que ofrece dar de baja el diálogo. */
  units: number
  /** Costo en el libro; `null` sin permiso de costos. */
  bookValue: string | null
  /** Parte de `bookValue` de unidades sin control de inventario: apagar el control no mueve la cuenta 1435. */
  uncontrolledValue: string | null
  /** Unidades sin costo conocido: darlas de baja no genera asiento. */
  uncostedUnits: number
}

export interface InactiveInventoryItem extends HeldInventory { pId: string }

export interface InactiveInventory extends HeldInventory {
  /** Productos eliminados (`pState` 0) que conservan existencias o valor. */
  products: number
  items: InactiveInventoryItem[]
}

interface Totals { units: number, value: bigint, uncontrolled: bigint, uncosted: number }

const empty = (): Totals => ({ units: 0, value: 0n, uncontrolled: 0n, uncosted: 0 })
const managed = (value: unknown): boolean => value === null || value === undefined || value === true || Number(value) === 1
const add = (totals: Totals, row: Row): void => {
  const controlled = managed(row.managed)
  const units = controlled ? Math.max(0, Number(row.stock ?? 0)) : 0
  const value = row.value === null || row.value === undefined ? null : BigInt(String(row.value))

  totals.units += units
  totals.value += value ?? 0n
  if (!controlled) totals.uncontrolled += value ?? 0n
  else if (value === null) totals.uncosted += units
}
const view = (totals: Totals, showCosts: boolean): HeldInventory => ({
  units: totals.units,
  bookValue: showCosts ? formatMinor(totals.value) : null,
  uncontrolledValue: showCosts ? formatMinor(totals.uncontrolled) : null,
  uncostedUnits: totals.uncosted
})
/** La capa existe solo en comercios con la migración de valoración: sin ella no hay costo que informar. */
const layersReady = async (tx: TransactionPort, storeId: string): Promise<boolean> => {
  const transaction = tx.transaction as Transaction | undefined

  if (!transaction) return false
  const db = connect()

  return await tableHasColumns({
    dialect: db.getDialect(), schema: getTenantName(storeId),
    query: async <T>(sql: string, params: Record<string, unknown>) => await db.query(sql, { type: QueryTypes.SELECT, replacements: params, transaction }) as T[]
  }, 'inventory_cost_layers', ['qtyOnHand', 'valueMinor'])
}
/**
 * Unidades con existencias o con valor en libros de los productos que cumplen `where` (alias `p`).
 * SQL y no modelos: cruza catálogo y capas de costo con claves UUID y texto en una sola lectura por tipo de unidad.
 */
const heldRows = async (tx: TransactionPort, storeId: string, where: string, params: Record<string, unknown>): Promise<Row[]> => {
  const valued = await layersReady(tx, storeId)
  const value = valued ? 'CAST(c."valueMinor" AS VARCHAR(40))' : 'NULL'
  const layer = (type: string, id: string): string => valued
    ? `LEFT JOIN ${tx.table('inventory_cost_layers')} c ON c."unitType"='${type}' AND c."unitId"=${id}`
    : ''
  const pid = 'CAST(p."pId" AS VARCHAR(36))'
  const held = (unit: string): string => valued ? `(${unit}."stock">0 OR c."valueMinor">0)` : `${unit}."stock">0`
  const products = await tx.query<Row>(`SELECT ${pid} AS "pId",p."stock" AS "stock",p."manageStock" AS "managed",${value} AS "value"
    FROM ${tx.table('product_models')} p ${layer('PRODUCT', pid)} WHERE ${where} AND ${held('p')}`, params)
  const extras = await tx.query<Row>(`SELECT ${pid} AS "pId",x."stock" AS "stock",x."manageStock" AS "managed",${value} AS "value"
    FROM ${tx.table('products_extras')} x JOIN ${tx.table('product_models')} p ON ${pid}=x."pId" ${layer('EXTRA', 'x."exPid"')}
    WHERE ${where} AND x."exState"=:activeExtra AND ${held('x')}`, { ...params, activeExtra: ACTIVE })

  return products.concat(extras)
}

/** Lo que conserva un producto, esté activo o no: el diálogo avisa del valor que la baja no alcanza. */
export const heldInventoryOf = async (tx: TransactionPort, storeId: string, pId: string, showCosts: boolean): Promise<HeldInventory> => {
  const totals = empty()

  for (const row of await heldRows(tx, storeId, 'p."pId"=:pId', { pId })) add(totals, row)

  return view(totals, showCosts)
}

/** Totales de todos los productos eliminados y el detalle de los pedidos en `pIds` (los de la página visible). */
export const inactiveInventoryOf = async (tx: TransactionPort, storeId: string, pIds: readonly string[], showCosts: boolean): Promise<InactiveInventory> => {
  const total = empty()
  const byProduct = new Map<string, Totals>()

  for (const row of await heldRows(tx, storeId, 'p."pState"=:disabled', { disabled: DISABLED })) {
    const units = managed(row.managed) ? Number(row.stock ?? 0) : 0

    // Sin control no hay existencias que contar: solo interesa si dejó valor en el libro.
    if (units <= 0 && Number(row.value ?? 0) <= 0) continue
    const pId = String(row.pId)
    const own = byProduct.get(pId) ?? empty()

    add(own, row)
    byProduct.set(pId, own)
    add(total, row)
  }

  return {
    products: byProduct.size,
    ...view(total, showCosts),
    items: [...new Set(pIds.map(String))].flatMap(pId => {
      const own = byProduct.get(pId)

      return own ? [{ pId, ...view(own, showCosts) }] : []
    })
  }
}
