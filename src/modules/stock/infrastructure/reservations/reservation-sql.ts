import { randomUUID } from 'node:crypto'

import { QueryTypes, type Transaction } from 'sequelize'

import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'

import type { InventoryUnitType } from '../../domain/inventory-reservation'

const missingTable = (error: unknown): boolean => /no such table|does not exist/i.test(error instanceof Error ? error.message : String(error))

/**
 * Whether the tenant already has the reservation tables, checked OUTSIDE the caller's
 * transaction: on Postgres a failed statement aborts the whole transaction (25P02),
 * so "try and ignore" inside a sale is not an option. Positive answers are cached.
 */
const migrated = new Map<string, { ok: boolean; at: number }>()
async function hasReservationTables (tenant: string): Promise<boolean> {
  const cached = migrated.get(tenant)
  if (cached && (cached.ok || Date.now() - cached.at < 60_000)) return cached.ok
  let ok = false
  try {
    // describeTable resolves "schema.table" the same way the migrations do on SQLite and Postgres.
    await connect().getQueryInterface().describeTable({ tableName: 'inventory_reservations', schema: tenant })
    ok = true
  } catch {
    ok = false
  }
  migrated.set(tenant, { ok, at: Date.now() })

  return ok
}

const quote = (schema: string, tableName: string): string => {
  const generator = connect().getQueryInterface().queryGenerator as unknown as { quoteTable: (table: { schema: string; tableName: string }) => string }

  return generator.quoteTable({ schema, tableName })
}

/**
 * Outstanding committed units of one inventory unit (ACTIVE reservations), read in
 * the caller's transaction. A tenant created before reservations existed has none.
 */
export async function reservedQuantity (tenant: string, unitType: InventoryUnitType, unitId: string, transaction?: Transaction): Promise<number> {
  if (!await hasReservationTables(tenant)) return 0
  try {
    const [row] = await connect().query<{ reserved: number | string | null }>(
      `SELECT SUM("quantity"-"consumedQty"-"releasedQty") AS "reserved" FROM ${quote(tenant, 'inventory_reservations')}
        WHERE "unitType"=:unitType AND "unitId"=:unitId AND "status"='ACTIVE'`,
      { type: QueryTypes.SELECT, replacements: { unitType, unitId }, transaction })

    return Number(row?.reserved ?? 0)
  } catch (error) {
    if (missingTable(error)) return 0
    throw error
  }
}

/** Type of the rows the inventory relay consumes; outbox_events is shared with other modules. */
export const INVENTORY_OUTBOX_EVENT = 'INVENTORY_AVAILABILITY_CHANGED'

/** Outbox row in the caller's transaction: availability of this unit changed. */
export async function enqueueAvailabilityChange (tenant: string, idStore: string, unitType: InventoryUnitType, unitId: string, transaction?: Transaction): Promise<void> {
  if (!await hasReservationTables(tenant)) return
  try {
    await connect().query(`INSERT INTO ${quote(tenant, 'outbox_events')} ("eventId","idStore","type","payload","createdAt","publishedAt","attempts")
      VALUES (:id,:store,:type,:payload,:at,NULL,0)`, {
      replacements: { id: randomUUID(), store: idStore, type: INVENTORY_OUTBOX_EVENT, payload: JSON.stringify({ units: [{ unitType, unitId }] }), at: new Date().toISOString() },
      transaction
    })
  } catch (error) {
    if (!missingTable(error)) throw error
  }
}
