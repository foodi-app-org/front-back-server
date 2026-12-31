import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import type { GraphQLContext } from '@shared/types/context'

import {
 type Availability, availability, type InventoryUnitType
} from '../../domain/inventory-reservation'
import { committedToOrders, loadOpenOrderUnits } from './open-order-units'

type Reserved = Map<string, number>
interface ReservationTotals { reserved: Reserved, blocked: Reserved }

/** One query per GraphQL request (not one per product card): Σ active reservations of the store. */
const perRequest = new WeakMap<object, Promise<ReservationTotals>>()
const missingTable = (error: unknown): boolean => /no such table|does not exist/i.test(error instanceof Error ? error.message : String(error))
/** Σ reservas ACTIVAS por unidad (`"<unitType>:<unitId>"`) y su parte apartada por daño o vencimiento. */
const loadReservationTotals = async (storeId: string): Promise<ReservationTotals> => {
  const cash = new SequelizeCashRepository(storeId)

  try {
    const rows = await (cash.read ? cash.read.bind(cash) : cash.transaction.bind(cash))(tx => tx.query<{ unitType: string; unitId: string; reserved: number | string; blocked: number | string }>(
      `SELECT "unitType","unitId",SUM("quantity"-"consumedQty"-"releasedQty") AS "reserved",
          SUM(CASE WHEN "sourceType"='LOT_HOLD' THEN "quantity"-"consumedQty"-"releasedQty" ELSE 0 END) AS "blocked" FROM ${tx.table('inventory_reservations')}
        WHERE "status"='ACTIVE' GROUP BY "unitType","unitId"`))
    const by = (field: 'reserved' | 'blocked'): Reserved => new Map(rows.map(row => [`${row.unitType}:${row.unitId}`, Number(row[field] ?? 0)]))

    return { reserved: by('reserved'), blocked: by('blocked') }
  } catch (error) {
    if (missingTable(error)) return { reserved: new Map(), blocked: new Map() }
    throw error
  }
}

/** Σ reservas ACTIVAS por unidad. Acotado por las cuentas abiertas, no por el catálogo. */
export const loadActiveReservations = async (storeId: string): Promise<Reserved> => (await loadReservationTotals(storeId)).reserved

const totalsOf = async (context: GraphQLContext, storeId: string): Promise<ReservationTotals> => {
  let pending = perRequest.get(context)

  if (!pending) {
    pending = loadReservationTotals(storeId)
    perRequest.set(context, pending)
  }

  return await pending
}

/** Unidades apartadas por daño o vencimiento: van dentro de lo reservado, pero ninguna cuenta las espera. */
export const blockedOf = async (context: GraphQLContext, unitType: InventoryUnitType, unitId: string | null | undefined): Promise<number> =>
  context.restaurant && unitId ? (await totalsOf(context, context.restaurant)).blocked.get(`${unitType}:${unitId}`) ?? 0 : 0

/** Availability of a product/extra row for the current request (tenant from the session). */
export async function availabilityOf (context: GraphQLContext, unitType: InventoryUnitType, unitId: string | null | undefined,
  row: { stock?: unknown; manageStock?: unknown }): Promise<Availability> {
  const storeId = context.restaurant ?? ''
  const managed = row.manageStock === null || row.manageStock === undefined ? true : row.manageStock === true || Number(row.manageStock) === 1

  if (!storeId || !unitId) return availability(Number(row.stock ?? 0), 0, managed)

  return availability(Number(row.stock ?? 0), (await totalsOf(context, storeId)).reserved.get(`${unitType}:${unitId}`) ?? 0, managed)
}

/** Una lectura por petición GraphQL (no una por tarjeta): unidades por producto en cuentas abiertas y pedidos en espera. */
const openPerRequest = new WeakMap<object, Promise<Map<string, number>>>()
const openUnitsOf = async (context: GraphQLContext, storeId: string): Promise<Map<string, number>> => {
  let pending = openPerRequest.get(context)

  if (!pending) {
    const cash = new SequelizeCashRepository(storeId)

    pending = (cash.read ? cash.read.bind(cash) : cash.transaction.bind(cash))(tx => loadOpenOrderUnits(tx, storeId))
    openPerRequest.set(context, pending)
  }

  return await pending
}

/**
 * Unidades del producto que están en cuentas de mesa abiertas y pedidos en espera. Con control de inventario
 * es lo reservado (la cifra que ya limita la venta); sin él no hay reserva y se cuenta de las líneas.
 */
export async function openOrderUnitsOf (context: GraphQLContext, pId: string | null | undefined, row: { manageStock?: unknown }): Promise<number> {
  const storeId = context.restaurant ?? ''

  if (!storeId || !pId) return 0
  const managed = row.manageStock === null || row.manageStock === undefined ? true : row.manageStock === true || Number(row.manageStock) === 1

  if (!managed) return (await openUnitsOf(context, storeId)).get(pId) ?? 0
  const totals = await totalsOf(context, storeId)

  return committedToOrders(totals.reserved.get(`PRODUCT:${pId}`) ?? 0, totals.blocked.get(`PRODUCT:${pId}`) ?? 0)
}
