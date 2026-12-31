import { randomUUID } from 'node:crypto'

import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { QueryTypes, type Transaction } from 'sequelize'

import type { OriginDemand } from '../../domain/inventory-lots'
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
 * `onlyBlocked`: just the part set aside for damage or expiry (LOT_HOLD).
 */
export async function reservedQuantity (tenant: string, unitType: InventoryUnitType, unitId: string, transaction?: Transaction, onlyBlocked = false): Promise<number> {
  if (!await hasReservationTables(tenant)) return 0
  try {
    const [row] = await connect().query<{ reserved: number | string | null }>(
      `SELECT SUM("quantity"-"consumedQty"-"releasedQty") AS "reserved" FROM ${quote(tenant, 'inventory_reservations')}
        WHERE "unitType"=:unitType AND "unitId"=:unitId AND "status"='ACTIVE'${onlyBlocked ? ' AND "sourceType"=\'LOT_HOLD\'' : ''}`,
      { type: QueryTypes.SELECT, replacements: { unitType, unitId }, transaction })

    return Number(row?.reserved ?? 0)
  } catch (error) {
    if (missingTable(error)) return 0
    throw error
  }
}

/**
 * Units each transaction took from the reservations of the tab or parked order it charges, still to be decremented by
 * its lines. Keyed by the transaction object: a rollback drops them with it (same lifetime as the staged sale cost).
 */
const consumedUnits = new WeakMap<object, Map<string, number>>()

export function recordConsumedUnits (transaction: object, unitType: InventoryUnitType, unitId: string, quantity: number): void {
  const units = consumedUnits.get(transaction) ?? new Map<string, number>()

  units.set(`${unitType}:${unitId}`, (units.get(`${unitType}:${unitId}`) ?? 0) + quantity)
  consumedUnits.set(transaction, units)
}

/** Takes up to `quantity` of those units for one line; returns how many the line had reserved. */
export function takeConsumedUnits (unitType: InventoryUnitType, unitId: string, quantity: number, transaction?: object): number {
  const units = transaction ? consumedUnits.get(transaction) : undefined
  const taken = Math.min(quantity, units?.get(`${unitType}:${unitId}`) ?? 0)

  if (units && taken > 0) units.set(`${unitType}:${unitId}`, units.get(`${unitType}:${unitId}`)! - taken)

  return taken
}

/** Lote del que era cada una de esas unidades: la venta sale del mismo que tenía asignado la cuenta. */
const consumedLots = new WeakMap<object, Map<string, Map<string, number>>>()

export function recordConsumedLot (transaction: object, unitType: InventoryUnitType, unitId: string, lotId: string, quantity: number): void {
  const units = consumedLots.get(transaction) ?? new Map<string, Map<string, number>>()
  const lots = units.get(`${unitType}:${unitId}`) ?? new Map<string, number>()

  lots.set(lotId, (lots.get(lotId) ?? 0) + quantity)
  units.set(`${unitType}:${unitId}`, lots)
  consumedLots.set(transaction, units)
}

export const consumedLotsOf = (transaction: object, unitType: InventoryUnitType, unitId: string): Map<string, number> =>
  consumedLots.get(transaction)?.get(`${unitType}:${unitId}`) ?? new Map()

/** Lo que cada línea de la venta va a pedir de una unidad, para no quitarle a una lo que otra eligió. Vive lo que la transacción. */
const saleDemands = new WeakMap<object, Map<string, OriginDemand[]>>()

export function recordSaleDemand (transaction: object, unitType: InventoryUnitType, unitId: string, demand: OriginDemand): void {
  const units = saleDemands.get(transaction) ?? new Map<string, OriginDemand[]>()

  units.set(`${unitType}:${unitId}`, [...(units.get(`${unitType}:${unitId}`) ?? []), demand])
  saleDemands.set(transaction, units)
}

/** Da por atendida una línea y devuelve lo que aún piden las demás. */
export function takeSaleDemand (transaction: object, unitType: InventoryUnitType, unitId: string, demand: OriginDemand): OriginDemand[] {
  const units = saleDemands.get(transaction)
  const pending = [...(units?.get(`${unitType}:${unitId}`) ?? [])]
  const index = pending.findIndex(item => item.quantity === demand.quantity && item.stockOrigin === demand.stockOrigin)

  if (index >= 0) pending.splice(index, 1)
  units?.set(`${unitType}:${unitId}`, pending)

  return pending
}

/**
 * Lo que una cuenta tenía antes de que esta transacción la cobre, la vuelva a guardar o reactive el control.
 * - lost: por elección, unidades que una merma pasó a otro lote (N11);
 * - kept: por lote vencido, unidades que ya tenía asignadas y conserva (N10);
 * - before: asignaciones que había al apagar el control de inventario.
 */
export interface AccountMemory { lost: Map<string, number>, kept: Map<string, number>, before: LotAssignment[] }
export interface LotAssignment { sourceType: string, sourceId: string, sessionId: string, lotId: string, qty: number, pinned: boolean }
const memories = new WeakMap<object, Map<string, AccountMemory>>()

export function memoryOf (transaction: object, unitType: InventoryUnitType, unitId: string): AccountMemory {
  const units = memories.get(transaction) ?? new Map<string, AccountMemory>()
  const memory = units.get(`${unitType}:${unitId}`) ?? { lost: new Map(), kept: new Map(), before: [] }

  units.set(`${unitType}:${unitId}`, memory)
  memories.set(transaction, units)

  return memory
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
