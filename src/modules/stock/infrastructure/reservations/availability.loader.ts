import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import type { GraphQLContext } from '@shared/types/context'

import { availability, type Availability, type InventoryUnitType } from '../../domain/inventory-reservation'

type Reserved = Map<string, number>

/** One query per GraphQL request (not one per product card): Σ active reservations of the store. */
const perRequest = new WeakMap<object, Promise<Reserved>>()

const missingTable = (error: unknown): boolean => /no such table|does not exist/i.test(error instanceof Error ? error.message : String(error))

const loadReserved = async (storeId: string): Promise<Reserved> => {
  const cash = new SequelizeCashRepository(storeId)
  try {
    const rows = await (cash.read ? cash.read.bind(cash) : cash.transaction.bind(cash))(tx => tx.query<{ unitType: string; unitId: string; reserved: number | string }>(
      `SELECT "unitType","unitId",SUM("quantity"-"consumedQty"-"releasedQty") AS "reserved" FROM ${tx.table('inventory_reservations')}
        WHERE "status"='ACTIVE' GROUP BY "unitType","unitId"`))

    return new Map(rows.map(row => [`${row.unitType}:${row.unitId}`, Number(row.reserved ?? 0)]))
  } catch (error) {
    if (missingTable(error)) return new Map()
    throw error
  }
}

/** Availability of a product/extra row for the current request (tenant from the session). */
export async function availabilityOf (context: GraphQLContext, unitType: InventoryUnitType, unitId: string | null | undefined,
  row: { stock?: unknown; manageStock?: unknown }): Promise<Availability> {
  const storeId = context.restaurant ?? ''
  const managed = row.manageStock === null || row.manageStock === undefined ? true : row.manageStock === true || Number(row.manageStock) === 1
  if (!storeId || !unitId) return availability(Number(row.stock ?? 0), 0, managed)
  let pending = perRequest.get(context)
  if (!pending) {
    pending = loadReserved(storeId)
    perRequest.set(context, pending)
  }

  return availability(Number(row.stock ?? 0), (await pending).get(`${unitType}:${unitId}`) ?? 0, managed)
}
