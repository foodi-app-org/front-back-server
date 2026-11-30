import { randomUUID } from 'node:crypto'

import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'

import { InsufficientStockError } from '../../domain/errors/errors'
import {
  aggregateRequirements, availability, type Availability, compareUnits, firstShortfall, type InventoryUnitRef, shortfallMessage, unitKey
} from '../../domain/inventory-reservation'

const PRODUCTS = 'product_models'
const EXTRAS = 'products_extras'
const RESERVATIONS = 'inventory_reservations'
const OUTBOX = 'outbox_events'

type Row = Record<string, unknown>
type StockRow = { onHand: number; managed: boolean; name: string }

const managedFlag = (value: unknown): boolean => value === null || value === undefined ? true : value === true || Number(value) === 1

/** Shortfall raised as the stock domain error, with the breakdown the UI needs. */
export class InventoryUnavailableError extends InsufficientStockError {
  constructor (detail: { unitType: 'PRODUCT' | 'EXTRA'; unitId: string; requested: number; available: number; onHand: number; reserved: number; name: string }) {
    super(detail.unitId, detail.requested, detail.available, { onHand: detail.onHand, reserved: detail.reserved, unitType: detail.unitType, name: detail.name })
    this.message = shortfallMessage(detail)
    this.name = 'InventoryUnavailableError'
    Object.setPrototypeOf(this, InventoryUnavailableError.prototype)
  }
}

/**
 * Inventory reservations on the tenant schema, inside the CALLER's transaction
 * (table tab or sale): every method takes the transaction port, so reserving,
 * the order lines and the outbox event commit or roll back together.
 */
export class InventoryLedger {
  constructor (private readonly tx: TransactionPort, private readonly storeId: string) {}

  private table (name: string): string { return this.tx.table(name) }

  /**
   * Write-locks the units in deterministic order (Postgres row locks; SQLite already
   * serializes writers). Must run before reading availability in the same transaction.
   */
  async lock (units: readonly InventoryUnitRef[]): Promise<void> {
    const sorted = [...units].sort(compareUnits)
    for (const unit of sorted) {
      const [table, pk] = unit.unitType === 'PRODUCT' ? [PRODUCTS, 'pId'] : [EXTRAS, 'exPid']
      await this.tx.exec(`UPDATE ${this.table(table)} SET "stock"="stock" WHERE "${pk}"=:id`, { id: unit.unitId })
    }
  }

  async stock (units: readonly InventoryUnitRef[]): Promise<Map<string, StockRow>> {
    const result = new Map<string, StockRow>()
    const read = async (type: 'PRODUCT' | 'EXTRA', ids: string[]) => {
      if (ids.length === 0) return
      const params: Record<string, unknown> = {}
      const list = ids.map((id, index) => { params[`u${index}`] = id; return `:u${index}` }).join(',')
      const rows = type === 'PRODUCT'
        ? await this.tx.query<Row>(`SELECT "pId" AS "id","pName" AS "name","stock","manageStock" FROM ${this.table(PRODUCTS)} WHERE "pId" IN (${list})`, params)
        : await this.tx.query<Row>(`SELECT "exPid" AS "id","extraName" AS "name","stock","manageStock" FROM ${this.table(EXTRAS)} WHERE "exPid" IN (${list})`, params)
      for (const row of rows) {
        result.set(`${type}:${String(row.id)}`, { onHand: Number(row.stock ?? 0), managed: managedFlag(row.manageStock), name: String(row.name ?? row.id) })
      }
    }
    await read('PRODUCT', units.filter(unit => unit.unitType === 'PRODUCT').map(unit => unit.unitId))
    await read('EXTRA', units.filter(unit => unit.unitType === 'EXTRA').map(unit => unit.unitId))

    return result
  }

  /** Σ outstanding units of ACTIVE reservations per unit, optionally ignoring one tab (its own commitment). */
  async reserved (units: readonly InventoryUnitRef[], excludeSessionId?: string | null): Promise<Map<string, number>> {
    const result = new Map<string, number>()
    if (units.length === 0) return result
    const params: Record<string, unknown> = { store: this.storeId, ...(excludeSessionId ? { exclude: excludeSessionId } : {}) }
    const pairs = units.map((unit, index) => {
      params[`t${index}`] = unit.unitType
      params[`i${index}`] = unit.unitId

      return `("unitType"=:t${index} AND "unitId"=:i${index})`
    }).join(' OR ')
    const rows = await this.tx.query<Row>(`SELECT "unitType","unitId",SUM("quantity"-"consumedQty"-"releasedQty") AS "reserved"
      FROM ${this.table(RESERVATIONS)} WHERE "idStore"=:store AND "status"='ACTIVE' AND (${pairs})
      ${excludeSessionId ? 'AND "sessionId"<>:exclude' : ''} GROUP BY "unitType","unitId"`, params)
    for (const row of rows) result.set(`${String(row.unitType)}:${String(row.unitId)}`, Number(row.reserved ?? 0))

    return result
  }

  /** Availability of units right now (inside the caller's transaction). */
  async availability (units: readonly InventoryUnitRef[]): Promise<Map<string, Availability & InventoryUnitRef>> {
    const [stock, reserved] = [await this.stock(units), await this.reserved(units)]
    const result = new Map<string, Availability & InventoryUnitRef>()
    for (const unit of units) {
      const row = stock.get(unitKey(unit))
      if (row) result.set(unitKey(unit), { ...unit, ...availability(row.onHand, reserved.get(unitKey(unit)) ?? 0, row.managed) })
    }

    return result
  }

  /** Locks the units of order lines (global order) — call BEFORE locking the tab. */
  async lockLines (lines: ReadonlyArray<{ pId: string; quantity: number; extras: ReadonlyArray<{ exPid: string; quantity: number }> }>): Promise<void> {
    await this.lock(aggregateRequirements(lines))
  }

  /**
   * Reserves the units of new order lines atomically: locks them, checks the WHOLE
   * order against availability (grouped per unit) and inserts one reservation per
   * line and unit. Idempotent per line (UNIQUE source). Throws InventoryUnavailableError.
   */
  async reserve (input: {
    sessionId: string
    tableId: string
    actorId: string
    lines: ReadonlyArray<{ itemId: string; pId: string; quantity: number; extras: ReadonlyArray<{ exPid: string; quantity: number }> }>
  }): Promise<InventoryUnitRef[]> {
    const requirements = aggregateRequirements(input.lines)
    if (requirements.length === 0) return []
    await this.lock(requirements)
    const [stock, reserved] = [await this.stock(requirements), await this.reserved(requirements)]
    const shortfall = firstShortfall(requirements, stock, reserved)
    if (shortfall) throw new InventoryUnavailableError(shortfall)

    const at = new Date().toISOString()
    for (const line of input.lines) {
      const units: Array<InventoryUnitRef & { quantity: number }> = [
        { unitType: 'PRODUCT', unitId: line.pId, quantity: line.quantity },
        ...line.extras.filter(extra => extra.quantity > 0).map(extra => ({ unitType: 'EXTRA' as const, unitId: extra.exPid, quantity: extra.quantity }))
      ]
      for (const unit of units) {
        // Units without stock control are not committed (nothing to protect).
        if (!(stock.get(unitKey(unit))?.managed ?? false)) continue
        await this.tx.exec(`INSERT INTO ${this.table(RESERVATIONS)}
          ("reservationId","idStore","unitType","unitId","sourceType","sourceId","sessionId","tableId","quantity","consumedQty","releasedQty",
           "status","createdBy","createdAt","updatedAt","version")
          VALUES (:id,:store,:unitType,:unitId,'TABLE_SESSION_ITEM',:sourceId,:sessionId,:tableId,:quantity,0,0,'ACTIVE',:actor,:at,:at,1)
          ON CONFLICT ("sourceType","sourceId","unitType","unitId") DO NOTHING`, {
          id: randomUUID(), store: this.storeId, unitType: unit.unitType, unitId: unit.unitId, sourceId: line.itemId,
          sessionId: input.sessionId, tableId: input.tableId, quantity: unit.quantity, actor: input.actorId, at
        })
      }
    }
    await this.enqueue(requirements)

    return requirements
  }

  /** Releases what is still outstanding of the given lines (voided items). */
  async releaseItems (itemIds: readonly string[]): Promise<void> {
    if (itemIds.length === 0) return
    const params: Record<string, unknown> = { store: this.storeId, at: new Date().toISOString() }
    const list = itemIds.map((id, index) => { params[`s${index}`] = id; return `:s${index}` }).join(',')
    await this.close(`"sourceId" IN (${list})`, params, 'RELEASED')
  }

  /** Releases every active reservation of a cancelled tab. */
  async releaseSession (sessionId: string): Promise<void> {
    await this.close('"sessionId"=:session', { store: this.storeId, session: sessionId, at: new Date().toISOString() }, 'RELEASED')
  }

  /** The tab charged: its reservations are consumed (the sale decrements `stock` once). */
  async consumeSession (sessionId: string): Promise<void> {
    await this.close('"sessionId"=:session', { store: this.storeId, session: sessionId, at: new Date().toISOString() }, 'CONSUMED')
  }

  /** A transferred tab keeps its reservations (no release, no new reservation). */
  async moveSession (sessionId: string, tableId: string): Promise<void> {
    await this.tx.exec(`UPDATE ${this.table(RESERVATIONS)} SET "tableId"=:tableId,"updatedAt"=:at,"version"="version"+1
      WHERE "idStore"=:store AND "sessionId"=:session AND "status"='ACTIVE'`, { store: this.storeId, session: sessionId, tableId, at: new Date().toISOString() })
  }

  private async close (where: string, params: Record<string, unknown>, status: 'RELEASED' | 'CONSUMED'): Promise<void> {
    const affected = await this.tx.query<Row>(`SELECT DISTINCT "unitType","unitId" FROM ${this.table(RESERVATIONS)}
      WHERE "idStore"=:store AND "status"='ACTIVE' AND ${where}`, params)
    if (affected.length === 0) return
    const amount = status === 'RELEASED' ? '"releasedQty"="quantity"-"consumedQty"' : '"consumedQty"="quantity"-"releasedQty"'
    await this.tx.exec(`UPDATE ${this.table(RESERVATIONS)} SET ${amount},"status"='${status}',"updatedAt"=:at,"version"="version"+1
      WHERE "idStore"=:store AND "status"='ACTIVE' AND ${where}`, params)
    await this.enqueue(affected.map(row => ({ unitType: String(row.unitType) as 'PRODUCT' | 'EXTRA', unitId: String(row.unitId) })))
  }

  /**
   * Stock control of a unit was switched (same transaction as the switch):
   * - enabled: commit the units already ordered in open tabs (they were unprotected),
   * - disabled: release its reservations (an unmanaged unit is never limited).
   * Idempotent (UNIQUE source). Returns the units committed after the change.
   */
  async syncManagement (unit: InventoryUnitRef, managed: boolean): Promise<number> {
    const key = '"unitType"=:unitType AND "unitId"=:unitId'
    const params = { store: this.storeId, unitType: unit.unitType, unitId: unit.unitId, at: new Date().toISOString() }
    if (!managed) {
      await this.close(key, params, 'RELEASED')
      await this.enqueue([unit])
      return 0
    }
    let lines: Row[] = []
    try {
      lines = await this.tx.query<Row>(`SELECT i."itemId",i."pId",i."quantity",i."extras",i."addedBy",s."sessionId",s."tableId"
        FROM ${this.table('table_session_items')} AS i JOIN ${this.table('table_sessions')} AS s ON s."sessionId"=i."sessionId"
        WHERE i."idStore"=:store AND i."status"='ACTIVE' AND s."status" IN ('OPEN','PAYMENT_PENDING')
        ${unit.unitType === 'PRODUCT' ? 'AND i."pId"=:unitId' : ''}`, { store: this.storeId, unitId: unit.unitId })
    } catch {
      lines = [] // Tenant without table sessions.
    }
    let committed = 0
    for (const line of lines) {
      let quantity = Number(line.quantity)
      if (unit.unitType === 'EXTRA') {
        let extras: Array<{ exPid?: string; quantity?: number }> = []
        try { extras = typeof line.extras === 'string' ? JSON.parse(line.extras) : (line.extras as typeof extras) ?? [] } catch { extras = [] }
        quantity = extras.filter(extra => extra.exPid === unit.unitId).reduce((sum, extra) => sum + Number(extra.quantity ?? 0), 0)
      }
      if (!(quantity > 0)) continue
      await this.tx.exec(`INSERT INTO ${this.table(RESERVATIONS)}
        ("reservationId","idStore","unitType","unitId","sourceType","sourceId","sessionId","tableId","quantity","consumedQty","releasedQty",
         "status","createdBy","createdAt","updatedAt","version")
        VALUES (:id,:store,:unitType,:unitId,'TABLE_SESSION_ITEM',:sourceId,:sessionId,:tableId,:quantity,0,0,'ACTIVE',:actor,:at,:at,1)
        ON CONFLICT ("sourceType","sourceId","unitType","unitId") DO UPDATE SET
          "status"='ACTIVE',"quantity"=excluded."quantity","consumedQty"=0,"releasedQty"=0,"updatedAt"=excluded."updatedAt","version"=${RESERVATIONS}."version"+1`
        .replace(`${RESERVATIONS}."version"`, '"version"'), {
        id: randomUUID(), store: this.storeId, unitType: unit.unitType, unitId: unit.unitId, sourceId: String(line.itemId),
        sessionId: String(line.sessionId), tableId: String(line.tableId), quantity, actor: String(line.addedBy ?? 'system'), at: params.at
      })
      committed += quantity
    }
    await this.enqueue([unit])

    return committed
  }

  /** Outbox: availability of these units changed (published after commit by the relay). */
  async enqueue (units: readonly InventoryUnitRef[]): Promise<void> {
    if (units.length === 0) return
    await this.tx.exec(`INSERT INTO ${this.table(OUTBOX)} ("eventId","idStore","type","payload","createdAt","publishedAt","attempts")
      VALUES (:id,:store,'INVENTORY_AVAILABILITY_CHANGED',:payload,:at,NULL,0)`, {
      id: randomUUID(), store: this.storeId, at: new Date().toISOString(),
      payload: JSON.stringify({ units: units.map(unit => ({ unitType: unit.unitType, unitId: unit.unitId })) })
    })
  }
}
