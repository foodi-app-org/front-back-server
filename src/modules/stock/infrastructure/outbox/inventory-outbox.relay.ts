import { randomUUID } from 'node:crypto'

import type { PubSub } from 'graphql-subscriptions'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import type { DomainEvent, DomainSubscriber } from '@shared/domain/EventBus'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { eventBus } from '@shared/infrastructure/event-bus'
import { LogDanger } from '@shared/utils/logger.utils'
import { getTenantName } from '@shared/utils/tenant.utils'
import { QueryTypes } from 'sequelize'

import type { Availability, InventoryUnitRef } from '../../domain/inventory-reservation'
import { unitKey } from '../../domain/inventory-reservation'
import { InventoryLedger } from '../reservations/inventory-ledger'
import { committedToOrders, loadOpenOrderUnits } from '../reservations/open-order-units'
import { INVENTORY_OUTBOX_EVENT } from '../reservations/reservation-sql'

export const INVENTORY_AVAILABILITY_EVENT = 'inventory.availability.changed'
export const inventoryTopic = (storeId: string): string => `inventory.availability:${storeId}`

export interface InventoryAvailabilityPayload {
  eventId: string
  storeId: string
  /** Monotonic per store (ms): clients ignore anything older than what they have per unit. */
  version: number
  /** `blocked`: parte de `reserved` apartada por daño o vencimiento. Solo en CHANGE. */
  /** `openOrders`: unidades del producto en cuentas abiertas y pedidos en espera, controle o no inventario. Solo en CHANGE. */
  units: Array<InventoryUnitRef & Availability & { blocked?: number, openOrders?: number }>
  /**
   * Absent = CHANGE. REMOVED = the units no longer exist in the catalog (deleted).
   * UPDATED = catalog data other than stock changed (e.g. the cover image): clients refetch.
   */
  kind?: 'CHANGE' | 'REMOVED' | 'UPDATED'
}

interface InventoryAvailabilityEvent extends DomainEvent<InventoryAvailabilityPayload> {
  readonly name: typeof INVENTORY_AVAILABILITY_EVENT
}

const BATCH = 200
const missingTable = (error: unknown): boolean => /no such table|does not exist/i.test(error instanceof Error ? error.message : String(error))
const running = new Set<string>()
/** Stores that got new rows while a flush was running: flushed again right after. */
const dirty = new Set<string>()
const knownStores = new Set<string>()

/**
 * Transactional outbox relay for inventory availability.
 * Rows are written in the same transaction as the change (reserve, release, consume,
 * decrement). After commit this publishes the CURRENT availability of the affected
 * units and marks the rows published. At-least-once: a crash between publishing and
 * marking re-publishes later; consumers are idempotent (eventId + per-unit version).
 */
export async function flushInventoryOutbox (storeId: string): Promise<number> {
  if (!storeId) return 0
  if (running.has(storeId)) {
    // Never drop a change committed during a running flush: re-run when it finishes.
    dirty.add(storeId)

    return 0
  }
  running.add(storeId)
  knownStores.add(storeId)
  let total = 0

  try {
    // Loop until nothing is pending (batches of BATCH, plus changes that arrive meanwhile).
    for (;;) {
      dirty.delete(storeId)
      const published = await flushBatch(storeId)

      total += published
      if (published < BATCH && !dirty.has(storeId)) break
    }

    return total
  } finally {
    running.delete(storeId)
  }
}

async function flushBatch (storeId: string): Promise<number> {
  try {
    const cash = new SequelizeCashRepository(storeId)
    const pending = await cash.transaction(async tx => {
      const rows = await tx.query<{ eventId: string; payload: string }>(
        `SELECT "eventId","payload" FROM ${tx.table('outbox_events')} WHERE "publishedAt" IS NULL AND "type"=:type ORDER BY "createdAt" LIMIT ${BATCH}`,
        // Solo eventos de inventario: la outbox es compartida (p. ej. SALE_CANCELLATION_CREDIT_NOTE_REQUIRED) y este
        // relay marcaba como publicados eventos que no entiende.
        { type: INVENTORY_OUTBOX_EVENT })

      if (rows.length === 0) return null
      const units = new Map<string, InventoryUnitRef>()

      for (const row of rows) {
        try {
          for (const unit of (JSON.parse(row.payload) as { units?: InventoryUnitRef[] }).units ?? []) units.set(unitKey(unit), unit)
        } catch {
          // A malformed row is marked published below: it must not block the queue forever.
        }
      }
      const ledger = new InventoryLedger(tx, storeId)
      const current = await ledger.availability(Array.from(units.values()))
      const blocked = await ledger.blocked(Array.from(current.values()))
      // Sin control de inventario no hay reserva: lo que hay en pedidos se cuenta de las líneas.
      const loose = Array.from(current.values()).filter(unit => unit.unitType === 'PRODUCT' && !unit.managed).map(unit => unit.unitId)
      const open = await loadOpenOrderUnits(tx, storeId, loose)

      return {
        ids: rows.map(row => row.eventId),
        units: Array.from(current.values(), unit => {
          const held = blocked.get(unitKey(unit)) ?? 0

          return {
            ...unit,
            blocked: held,
            ...(unit.unitType === 'PRODUCT' ? { openOrders: unit.managed ? committedToOrders(unit.reserved, held) : open.get(unit.unitId) ?? 0 } : {})
          }
        })
      }
    })

    if (pending === null) return 0
    const payload: InventoryAvailabilityPayload = { eventId: randomUUID(), storeId, version: Date.now(), units: pending.units }

    eventBus.publish({ name: INVENTORY_AVAILABILITY_EVENT, occurredOn: new Date(), payload } as InventoryAvailabilityEvent)
    await cash.transaction(async tx => {
      const params: Record<string, unknown> = { at: new Date().toISOString() }
      const list = pending.ids.map((id, index) => { params[`e${index}`] = id

 return `:e${index}` }).join(',')

      await tx.exec(`UPDATE ${tx.table('outbox_events')} SET "publishedAt"=:at,"attempts"="attempts"+1 WHERE "eventId" IN (${list})`, params)
    })

    return pending.ids.length
  } catch (error) {
    if (!missingTable(error)) console.error('[inventory-outbox] flush failed', error instanceof Error ? error.message : error)

    return 0
  }
}

/**
 * Tells every session of the store that catalog units were deleted, so they drop them
 * from their caches at once (a cashier may be selling them right now).
 * Best effort: a session that misses it resyncs on its next READY (reconnection).
 * @param storeId - Store whose catalog changed.
 * @param units - Deleted units.
 */
export const publishInventoryRemoval = (storeId: string, units: readonly InventoryUnitRef[]): void => {
  if (!storeId || units.length === 0) return
  const payload: InventoryAvailabilityPayload = {
    eventId: randomUUID(),
    storeId,
    version: Date.now(),
    kind: 'REMOVED',
    units: units.map(unit => ({ ...unit, onHand: 0, reserved: 0, available: 0, shortage: 0, managed: false }))
  }

  try {
    eventBus.publish({ name: INVENTORY_AVAILABILITY_EVENT, occurredOn: new Date(), payload } as InventoryAvailabilityEvent)
  } catch (error) {
    // The deletion is already committed: a failed notification must not fail the mutation.
    LogDanger(`[inventory-outbox] removal notice failed for store ${storeId}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * Tells every session of the store that catalog data other than stock changed (e.g. a cover
 * image, a price), so they refresh their catalog. `units` names what changed (e.g. the edited
 * product) so an open sale can reprice only its affected lines; availability is zeroed because
 * clients never apply stock from this kind (old clients ignore the units). Best effort, like
 * `publishInventoryRemoval`.
 * @param storeId - Store whose catalog changed.
 * @param units - Changed units (optional; none = "something in the catalog changed").
 */
export const publishCatalogUpdated = (storeId: string, units: readonly InventoryUnitRef[] = []): void => {
  if (!storeId) return
  const payload: InventoryAvailabilityPayload = {
    eventId: randomUUID(),
    storeId,
    version: Date.now(),
    kind: 'UPDATED',
    units: units.map(unit => ({ ...unit, onHand: 0, reserved: 0, available: 0, shortage: 0, managed: false }))
  }

  try {
    eventBus.publish({ name: INVENTORY_AVAILABILITY_EVENT, occurredOn: new Date(), payload } as InventoryAvailabilityEvent)
  } catch (error) {
    // The change is already committed: a failed notification must not fail the mutation.
    LogDanger(`[inventory-outbox] catalog update notice failed for store ${storeId}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Post-commit flushes not finished yet (see settleInventoryFlushes). */
const inflight = new Set<Promise<unknown>>()

/** Fire-and-forget flush after a commit (never throws, never blocks the caller). */
export const scheduleInventoryFlush = (storeId: string): void => {
  // N23: flushBatch already logs its own failures ('[inventory-outbox] flush failed') and never throws,
  // so this catch only sees UNEXPECTED errors of the loop itself: logged here (not a duplicate), never rethrown.
  const job = new Promise<unknown>(resolve => {
    setTimeout(() => {
      resolve(flushInventoryOutbox(storeId).catch((error: unknown) => {
        LogDanger(`[inventory-outbox] scheduled flush failed for store ${storeId}: ${error instanceof Error ? error.message : String(error)}`)

        return 0
      }))
    }, 0)
  })

  inflight.add(job)
  void job.then(() => inflight.delete(job))
}

/**
 * N20: resolves once every scheduled post-commit flush (and the re-runs it triggers) has finished.
 * For whoever closes the connection (test sandboxes): no flush may outlive the database handle.
 */
export async function settleInventoryFlushes (): Promise<void> {
  while (inflight.size > 0) await Promise.allSettled(Array.from(inflight))
}

/** Event bus → per-store GraphQL topic. Registered in server.ts. */
export function inventoryAvailabilitySubscriber (pubsub: PubSub): DomainSubscriber<InventoryAvailabilityEvent> {
  return {
    eventName: INVENTORY_AVAILABILITY_EVENT,
    options: { type: 'light', concurrency: 1, retry: 0 },
    handler: async event => { if (event.payload) await pubsub.publish(inventoryTopic(event.payload.storeId), event.payload) }
  }
}

/**
 * Re-publishes rows left pending by a crash or a failed publish: every store once at
 * start-up, then the stores seen since, periodically.
 */
export function startInventoryOutboxSweeper (intervalMs = 30_000): () => void {
  let sweeps = 0
  const sweep = async (): Promise<void> => {
    sweeps += 1
    for (const store of knownStores) {
      // Cheap read first: only stores with pending rows open a write transaction.
      if (await hasPending(store)) await flushInventoryOutbox(store)
      if (sweeps % 120 === 0) await purgePublished(store)
      // Al arrancar y cada hora: lo que venció deja de ofrecerse.
      if (sweeps % 120 === 1) await (await import('../lots/lot-expiry')).expireStoreLots(store).catch((error: unknown) => { LogDanger(`[inventory-lots] expiry sweep failed for store ${store}: ${error instanceof Error ? error.message : String(error)}`) })
    }
  }

  void (async () => {
    try {
      const db = connect()
      const stores = db.getDialect() === 'postgres' ? '"public"."stores"' : '"public.stores"'
      const rows = await db.query<{ idStore: string }>(`SELECT "idStore" FROM ${stores}`, { type: QueryTypes.SELECT })

      for (const row of rows) if (row.idStore) knownStores.add(String(row.idStore))
    } catch (error) {
      console.error('[inventory-outbox] could not list stores', error instanceof Error ? error.message : error)
    }
    await sweep()
  })()
  const timer = setInterval(() => { void sweep() }, intervalMs)

  timer.unref?.()

  return () => clearInterval(timer)
}

const quote = (storeId: string, tableName: string): string => {
  const generator = connect().getQueryInterface().queryGenerator as unknown as { quoteTable: (table: { schema: string; tableName: string }) => string }

  return generator.quoteTable({ schema: getTenantName(storeId), tableName })
}

async function hasPending (storeId: string): Promise<boolean> {
  try {
    const rows = await connect().query(`SELECT 1 AS "x" FROM ${quote(storeId, 'outbox_events')} WHERE "publishedAt" IS NULL AND "type"=:type LIMIT 1`,
      { type: QueryTypes.SELECT, replacements: { type: INVENTORY_OUTBOX_EVENT } })

    return rows.length > 0
  } catch {
    return false
  }
}

/** Published rows are kept 7 days for diagnosis, then removed (the table never grows unbounded). */
async function purgePublished (storeId: string): Promise<void> {
  try {
    await connect().query(`DELETE FROM ${quote(storeId, 'outbox_events')} WHERE "publishedAt" IS NOT NULL AND "publishedAt" < :limit AND "type"=:type`,
      { replacements: { limit: new Date(Date.now() - 7 * 24 * 3600_000).toISOString(), type: INVENTORY_OUTBOX_EVENT } })
  } catch {
    // Missing table (tenant not migrated yet): nothing to purge.
  }
}
