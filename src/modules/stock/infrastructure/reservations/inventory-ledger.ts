import { randomUUID } from 'node:crypto'

import type { Transaction } from 'sequelize'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { pendingOrderProducts, reservationLines } from '@modules/pending_sales/domain/pending-sale'

import { InsufficientStockError } from '../../domain/errors/errors'
import { type OriginDemand, originRank } from '../../domain/inventory-lots'
import {
  aggregateRequirements, type Availability, availability, compareUnits, firstShortfall, type InventoryUnitRef, shortfallMessage, unitKey
} from '../../domain/inventory-reservation'
import type { InventoryLots } from '../lots/inventory-lots'
import { tenantTableExists } from './open-order-units'
import {
 INVENTORY_OUTBOX_EVENT, recordConsumedLot, recordConsumedUnits
} from './reservation-sql'

const PRODUCTS = 'product_models'
const EXTRAS = 'products_extras'
const RESERVATIONS = 'inventory_reservations'
const OUTBOX = 'outbox_events'

type Row = Record<string, unknown>
type StockRow = { onHand: number; managed: boolean; name: string }

const managedFlag = (value: unknown): boolean => value === null || value === undefined ? true : value === true || Number(value) === 1

/** Shortfall raised as the stock domain error, with the breakdown the UI needs. */
export class InventoryUnavailableError extends InsufficientStockError {
  constructor (detail: { unitType: 'PRODUCT' | 'EXTRA'; unitId: string; requested: number; available: number; onHand: number; reserved: number; blocked?: number; name: string }) {
    super(detail.unitId, detail.requested, detail.available, { onHand: detail.onHand, reserved: detail.reserved, blocked: detail.blocked, unitType: detail.unitType, name: detail.name })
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
    await this.lockRows(units)
    await this.enqueue(await this.lots()?.expire([...units].sort(compareUnits)) ?? [])
  }

  private async lockRows (units: readonly InventoryUnitRef[]): Promise<void> {
    const sorted = [...units].sort(compareUnits)

    for (const unit of sorted) {
      const [table, pk] = unit.unitType === 'PRODUCT' ? [PRODUCTS, 'pId'] : [EXTRAS, 'exPid']

      await this.tx.exec(`UPDATE ${this.table(table)} SET "stock"="stock" WHERE "${pk}"=:id`, { id: unit.unitId })
    }
  }

  /** Lotes en la misma transacción; los puertos simulados (sin transacción) no los llevan. */
  private lots (): InventoryLots | null {
    if (!this.tx.transaction) return null
    // Carga diferida: los puertos simulados de las pruebas no necesitan modelos Sequelize.
    const lots = require('../lots/inventory-lots') as typeof import('../lots/inventory-lots')

    return new lots.InventoryLots(this.storeId, this.tx.transaction as Transaction)
  }

  async stock (units: readonly InventoryUnitRef[]): Promise<Map<string, StockRow>> {
    const result = new Map<string, StockRow>()
    const read = async (type: 'PRODUCT' | 'EXTRA', ids: string[]) => {
      if (ids.length === 0) return
      const params: Record<string, unknown> = {}
      const list = ids.map((id, index) => { params[`u${index}`] = id

 return `:u${index}` }).join(',')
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

  /** Part of `reserved` set aside for damage or expiry (LOT_HOLD): no tab or parked order is waiting for it. */
  async blocked (units: readonly InventoryUnitRef[]): Promise<Map<string, number>> {
    if (units.length === 0) return new Map()
    const params: Record<string, unknown> = { store: this.storeId }
    const pairs = units.map((unit, index) => {
      params[`t${index}`] = unit.unitType
      params[`i${index}`] = unit.unitId

      return `("unitType"=:t${index} AND "unitId"=:i${index})`
    }).join(' OR ')
    const rows = await this.tx.query<Row>(`SELECT "unitType","unitId",SUM("quantity"-"consumedQty"-"releasedQty") AS "blocked"
      FROM ${this.table(RESERVATIONS)} WHERE "idStore"=:store AND "status"='ACTIVE' AND "sourceType"='LOT_HOLD' AND (${pairs}) GROUP BY "unitType","unitId"`, params)

    return new Map(rows.map(row => [`${String(row.unitType)}:${String(row.unitId)}`, Number(row.blocked ?? 0)]))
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
    /** Origin of the commitment: a table tab line (default), a POS waitlist line or a sale waiting for its QR payment. */
    sourceType?: 'TABLE_SESSION_ITEM' | 'PENDING_SALE_LINE' | 'WALLET_CHECKOUT_LINE'
    /** `stockOrigin`: origen que eligió quien vende, solo para el producto de la línea. */
    lines: ReadonlyArray<{ itemId: string; pId: string; quantity: number; stockOrigin?: string | null; extras: ReadonlyArray<{ exPid: string; quantity: number }> }>
  }): Promise<InventoryUnitRef[]> {
    const requirements = aggregateRequirements(input.lines)

    if (requirements.length === 0) return []
    await this.lock(requirements)
    const [stock, reserved] = [await this.stock(requirements), await this.reserved(requirements)]
    const shortfall = firstShortfall(requirements, stock, reserved)

    if (shortfall) throw new InventoryUnavailableError({ ...shortfall, blocked: (await this.blocked([shortfall])).get(unitKey(shortfall)) ?? 0 })

    const at = new Date().toISOString()
    const pins: Array<{ itemId: string; unit: InventoryUnitRef & { quantity: number }; stockOrigin: string }> = []
    const kept: Array<{ itemId: string; unit: InventoryUnitRef & { quantity: number } }> = []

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
          VALUES (:id,:store,:unitType,:unitId,:sourceType,:sourceId,:sessionId,:tableId,:quantity,0,0,'ACTIVE',:actor,:at,:at,1)
          ON CONFLICT ("sourceType","sourceId","unitType","unitId") DO NOTHING`, {
          id: randomUUID(), store: this.storeId, unitType: unit.unitType, unitId: unit.unitId, sourceId: line.itemId,
          sourceType: input.sourceType ?? 'TABLE_SESSION_ITEM',
          sessionId: input.sessionId, tableId: input.tableId, quantity: unit.quantity, actor: input.actorId, at
        })
        if (unit.unitType === 'PRODUCT' && line.stockOrigin) pins.push({ itemId: line.itemId, unit, stockOrigin: line.stockOrigin })
        if (this.lots()?.keeps(unit)) kept.push({ itemId: line.itemId, unit })
      }
    }
    // Un lote concreto antes que «cualquiera de este proveedor»: el resultado no depende del orden de las líneas.
    pins.sort((a, b) => originRank(a.stockOrigin) - originRank(b.stockOrigin))
    const sourceType = input.sourceType ?? 'TABLE_SESSION_ITEM'

    for (const pin of pins) await this.withReservation(sourceType, pin.itemId, pin.unit, async (lots, unit, id) => { await lots.pin(unit, id, pin.unit.quantity, pin.stockOrigin) })
    for (const item of kept) await this.withReservation(sourceType, item.itemId, item.unit, async (lots, unit, id) => { await lots.fillKept(unit, id, item.unit.quantity) })
    for (const unit of requirements) await this.lots()?.settle(unit)
    await this.lots()?.forgetKept(requirements)
    await this.enqueue(requirements)

    return requirements
  }

  /** Assigns lots to the line's reservation; a repeated request finds them already assigned and leaves them as is. */
  private async withReservation (sourceType: string, sourceId: string, { unitType, unitId }: InventoryUnitRef, assign: (lots: InventoryLots, unit: InventoryUnitRef, reservationId: string) => Promise<void>): Promise<void> {
    const lots = this.lots()

    if (!lots) return
    const [row] = await this.tx.query<Row>(`SELECT "reservationId" FROM ${this.table(RESERVATIONS)}
      WHERE "sourceType"=:sourceType AND "sourceId"=:sourceId AND "unitType"=:unitType AND "unitId"=:unitId`, { sourceType, sourceId, unitType, unitId })

    if (row) await assign(lots, { unitType, unitId }, String(row.reservationId))
  }

  /** Releases what is still outstanding of the given lines (voided items). */
  async releaseItems (itemIds: readonly string[]): Promise<void> {
    if (itemIds.length === 0) return
    const params: Record<string, unknown> = { store: this.storeId, at: new Date().toISOString() }
    const list = itemIds.map((id, index) => { params[`s${index}`] = id

 return `:s${index}` }).join(',')

    await this.close(`"sourceId" IN (${list})`, params, 'RELEASED')
    await this.enqueueItems(`"itemId" IN (${list})`, params)
  }

  /**
   * Releases a parked order that is about to be reserved again. It keeps what it already had: units of a lot that expired
   * meanwhile (N10) and a chosen origin whose lot was written off (N11). `ordered` is the order as last saved.
   */
  async releaseForReplace (sessionId: string, ordered: ReadonlyArray<OriginDemand & { pId: string }>): Promise<void> {
    await this.lots()?.remember('"idStore"=:store AND "status"=\'ACTIVE\' AND "sessionId"=:session', { store: this.storeId, session: sessionId }, ordered, true)
    await this.releaseSession(sessionId)
    // El carrito guardado puede ser ya el nuevo: lo que el pedido tenía antes viene en `ordered`.
    await this.enqueue(Array.from(new Set(ordered.map(line => line.pId)), unitId => ({ unitType: 'PRODUCT' as const, unitId })))
  }

  /** Releases every active reservation of a cancelled tab. */
  async releaseSession (sessionId: string): Promise<void> {
    await this.close('"sessionId"=:session', { store: this.storeId, session: sessionId, at: new Date().toISOString() }, 'RELEASED')
    await this.enqueueSession(sessionId)
  }

  /**
   * Administrative release of ONE unit's reservations held by the given origins (anomalies: orphan,
   * closed tab, finished order…). Other units of those origins are untouched. An origin is the pair
   * source + sessionId (a tab and a waitlist order may share the id). Returns units released: summed
   * with the same WHERE right before the UPDATE, in the same transaction; the caller holds the unit
   * lock (`lock`), so no concurrent movement of this unit can change it in between.
   */
  async releaseUnitOrigins (unit: InventoryUnitRef, origins: ReadonlyArray<{ source: 'TABLE' | 'WAITLIST'; sessionId: string }>): Promise<number> {
    if (origins.length === 0) return 0
    const params: Record<string, unknown> = { store: this.storeId, unitType: unit.unitType, unitId: unit.unitId, at: new Date().toISOString() }
    const list = origins.map(({ source, sessionId }, index) => {
      params[`o${index}`] = sessionId

      return `("sessionId"=:o${index} AND "sourceType"${source === 'WAITLIST' ? '=' : '<>'}'PENDING_SALE_LINE' AND "sourceType"<>'WALLET_CHECKOUT_LINE')`
    }).join(' OR ')
    const where = `"unitType"=:unitType AND "unitId"=:unitId AND (${list})`
    const [row] = await this.tx.query<Row>(`SELECT COALESCE(SUM("quantity"-"consumedQty"-"releasedQty"),0) AS "outstanding" FROM ${this.table(RESERVATIONS)}
      WHERE "idStore"=:store AND "status"='ACTIVE' AND ${where}`, params)

    await this.close(where, params, 'RELEASED')

    return Number(row?.outstanding ?? 0)
  }

  /**
   * The tab charged: its reservations are consumed (the sale decrements `stock` once). `ordered`: what a parked order had
   * asked for, so the sale can tell an origin lost to a write-off (N11) from one chosen just now.
   */
  async consumeSession (sessionId: string, ordered: ReadonlyArray<OriginDemand & { pId: string }> = []): Promise<void> {
    if (ordered.some(line => line.stockOrigin !== null)) await this.lots()?.remember('"idStore"=:store AND "status"=\'ACTIVE\' AND "sessionId"=:session', { store: this.storeId, session: sessionId }, ordered, false)
    await this.close('"sessionId"=:session', { store: this.storeId, session: sessionId, at: new Date().toISOString() }, 'CONSUMED')
    await this.enqueueSession(sessionId)
  }

  /**
   * Lines moved to another tab (merged tabs, "separar"): their reservations follow them as they are
   * (no release, no new reservation, quantities untouched), then open locators are notified.
   */
  async moveItems (itemIds: readonly string[], fromSessionId: string, sessionId: string, tableId: string): Promise<void> {
    if (itemIds.length === 0) return
    const params: Record<string, unknown> = { store: this.storeId, from: fromSessionId, session: sessionId, tableId, at: new Date().toISOString() }
    const list = itemIds.map((id, index) => { params[`s${index}`] = id

 return `:s${index}` }).join(',')

    await this.tx.exec(`UPDATE ${this.table(RESERVATIONS)} SET "sessionId"=:session,"tableId"=:tableId,"updatedAt"=:at,"version"="version"+1
      WHERE "idStore"=:store AND "sessionId"=:from AND "status"='ACTIVE' AND "sourceId" IN (${list})`, params)
    await this.touchSession(sessionId)
  }

  /** A transferred tab keeps its reservations (no release, no new reservation). */
  async moveSession (sessionId: string, tableId: string): Promise<void> {
    await this.tx.exec(`UPDATE ${this.table(RESERVATIONS)} SET "tableId"=:tableId,"updatedAt"=:at,"version"="version"+1
      WHERE "idStore"=:store AND "sessionId"=:session AND "status"='ACTIVE'`, { store: this.storeId, session: sessionId, tableId, at: new Date().toISOString() })
    await this.touchSession(sessionId)
  }

  /**
   * The WHERE of a tab's commitments changed (moved table, new handler) but not the quantities:
   * enqueue an availability event for its units so open locators refetch (the event carries only
   * unit ids and aggregates, never the tab, table or handler).
   */
  async touchSession (sessionId: string): Promise<void> {
    const units = await this.tx.query<Row>(`SELECT DISTINCT "unitType","unitId" FROM ${this.table(RESERVATIONS)}
      WHERE "idStore"=:store AND "sessionId"=:session AND "status"='ACTIVE'`, { store: this.storeId, session: sessionId })

    await this.enqueue(units.map(row => ({ unitType: String(row.unitType) as 'PRODUCT' | 'EXTRA', unitId: String(row.unitId) })))
  }

  private async close (where: string, params: Record<string, unknown>, status: 'RELEASED' | 'CONSUMED'): Promise<void> {
    const affected = await this.tx.query<Row>(`SELECT "unitType","unitId",SUM("quantity"-"consumedQty"-"releasedQty") AS "outstanding" FROM ${this.table(RESERVATIONS)}
      WHERE "idStore"=:store AND "status"='ACTIVE' AND ${where} GROUP BY "unitType","unitId"`, params)

    if (affected.length === 0) return
    // The sale that consumes them may take these units from what is physically there, even after an approved shortage.
    if (status === 'CONSUMED' && this.tx.transaction) {
      for (const row of affected) recordConsumedUnits(this.tx.transaction as object, String(row.unitType) as 'PRODUCT' | 'EXTRA', String(row.unitId), Number(row.outstanding ?? 0))
      for (const row of await this.lots()!.allocated(`"idStore"=:store AND "status"='ACTIVE' AND ${where}`, params)) recordConsumedLot(this.tx.transaction as object, row.unitType, row.unitId, row.lotId, row.qty)
    }
    const amount = status === 'RELEASED' ? '"releasedQty"="quantity"-"consumedQty"' : '"consumedQty"="quantity"-"releasedQty"'

    await this.tx.exec(`UPDATE ${this.table(RESERVATIONS)} SET ${amount},"status"='${status}',"updatedAt"=:at,"version"="version"+1
      WHERE "idStore"=:store AND "status"='ACTIVE' AND ${where}`, params)
    // Lo liberado completa a las cuentas que habían quedado sin lote; al cobrar, reparte la salida de la venta.
    if (status === 'RELEASED') for (const row of affected) await this.lots()?.settle({ unitType: String(row.unitType) as 'PRODUCT' | 'EXTRA', unitId: String(row.unitId) })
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
      // Lo apartado en un lote sigue apartado. Si el apagado vació los lotes (producto), `InventoryLots.restore` lo repone al reactivar.
      await this.close(`${key} AND "sourceType"<>'LOT_HOLD'`, params, 'RELEASED')
      await this.enqueue([unit])

      return 0
    }
    // Existencias que ya estaban antes de activar el control: quedan con lote y, si vencieron, apartadas (al final, cuando
    // las cuentas ya recuperaron lo suyo).
    await this.lockRows([unit])
    await this.lots()?.align(unit)
    // R4: comprobar que la tabla existe ANTES de consultarla. Tragar el error de la query dentro de la
    // transacción dejaría a Postgres con la transacción abortada (error opaco al reactivar); otro error se relanza.
    const lines: Row[] = await this.tableExists('table_session_items') && await this.tableExists('table_sessions')
      ? await this.tx.query<Row>(`SELECT i."itemId",i."pId",i."quantity",i."extras",i."addedBy",s."sessionId",s."tableId"
        FROM ${this.table('table_session_items')} AS i JOIN ${this.table('table_sessions')} AS s ON s."sessionId"=i."sessionId"
        WHERE i."idStore"=:store AND i."status"='ACTIVE' AND s."status" IN ('OPEN','PAYMENT_PENDING')
        `, { store: this.storeId })
      : [] // Tenant without table sessions.
    const uses = unit.unitType === 'PRODUCT' ? await this.recipeUses(unit.unitId) : new Map<string, number>()
    let committed = 0

    for (const line of lines) {
      let quantity = Number(line.quantity) * (uses.get(String(line.pId)) ?? 1)

      if (unit.unitType === 'PRODUCT' && line.pId !== unit.unitId && !uses.has(String(line.pId))) continue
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
    const orders = new Map<string, OriginDemand[]>()

    committed += await this.recommitWaitlist(unit, params.at, orders)
    await this.lots()?.reassign(unit, orders)
    await this.lots()?.settle(unit)
    await this.lots()?.expire([unit])
    await this.enqueue([unit])

    return committed
  }

  /** Units of the ingredient each dish with an active recipe takes per serving. */
  private async recipeUses (ingredientId: string): Promise<Map<string, number>> {
    if (!await this.tableExists('product_recipe_lines')) return new Map() // Tenant without recipes.
    const rows = await this.tx.query<Row>(`SELECT r."productId",l."qty" FROM ${this.table('product_recipe_lines')} AS l JOIN ${this.table('product_recipes')} AS r ON r."id"=l."recipeId"
      WHERE r."idStore"=:store AND r."active"=:on AND l."ingredientId"=:ingredientId`, { store: this.storeId, on: true, ingredientId })

    return new Map(rows.map(row => [String(row.productId), Number(row.qty)]))
  }

  /**
   * RT-05-03: al reactivar el control de stock también vuelve a comprometer lo que apartan los pedidos
   * en espera activos (la desactivación los liberó). Una fila por pedido y unidad (sourceId = id del
   * pedido): idempotente y la cierra el releaseSession/consumeSession del pedido como a las demás. Deja en `origins` el
   * origen que cada pedido tiene elegido para esta unidad.
   */
  private async recommitWaitlist (unit: InventoryUnitRef, at: unknown, origins: Map<string, OriginDemand[]>): Promise<number> {
    if (!await this.tableExists('pending_sales')) return 0 // Tenant sin lista de espera (R4: sin tragar errores).
    const uses = unit.unitType === 'PRODUCT' ? await this.recipeUses(unit.unitId) : new Map<string, number>()
    const orders = await this.tx.query<Row>(`SELECT "id","snapshot","createdBy" FROM ${this.table('pending_sales')}
      WHERE "idStore"=:store AND "status" IN ('PENDING','IN_PROGRESS')`, { store: this.storeId })
    let committed = 0

    for (const order of orders) {
      let lines: ReturnType<typeof reservationLines> = []

      try { lines = reservationLines(String(order.snapshot ?? '')) } catch { lines = [] }
      const quantity = lines.reduce((sum, line) => sum + (unit.unitType === 'PRODUCT'
        ? (line.pId === unit.unitId ? line.quantity : line.quantity * (uses.get(line.pId) ?? 0))
        : line.extras.filter(extra => extra.exPid === unit.unitId).reduce((total, extra) => total + extra.quantity, 0)), 0)

      if (!(quantity > 0)) continue
      const chosen = unit.unitType === 'PRODUCT' ? lines.filter(line => line.pId === unit.unitId && line.stockOrigin) : []

      if (chosen.length > 0) origins.set(String(order.id), chosen.map(line => ({ quantity: line.quantity, stockOrigin: line.stockOrigin ?? null })))
      await this.tx.exec(`INSERT INTO ${this.table(RESERVATIONS)}
        ("reservationId","idStore","unitType","unitId","sourceType","sourceId","sessionId","tableId","quantity","consumedQty","releasedQty",
         "status","createdBy","createdAt","updatedAt","version")
        VALUES (:id,:store,:unitType,:unitId,'PENDING_SALE_LINE',:sessionId,:sessionId,'POS_WAITLIST',:quantity,0,0,'ACTIVE',:actor,:at,:at,1)
        ON CONFLICT ("sourceType","sourceId","unitType","unitId") DO UPDATE SET
          "status"='ACTIVE',"quantity"=excluded."quantity","consumedQty"=0,"releasedQty"=0,"updatedAt"=excluded."updatedAt","version"="version"+1`, {
        id: randomUUID(), store: this.storeId, unitType: unit.unitType, unitId: unit.unitId, sessionId: String(order.id),
        quantity, actor: String(order.createdBy ?? 'system'), at
      })
      committed += quantity
    }

    return committed
  }

  /**
   * R4: existencia de una tabla del tenant sin provocar errores dentro de la transacción. El TransactionPort no
   * expone el dialecto: `table()` devuelve `"schema"."tabla"` en Postgres y `"schema.tabla"` en SQLite.
   */
  private async tableExists (name: string): Promise<boolean> {
    return await tenantTableExists(this.tx, name)
  }

  /**
   * Un producto sin control de inventario no tiene reserva que cerrar, pero el catálogo muestra cuántas unidades
   * suyas hay en pedidos: avisa de los productos de esas líneas de mesa (el relay publica el dato ya confirmado).
   */
  private async enqueueItems (filter: string, params: Record<string, unknown>): Promise<void> {
    if (!await this.tableExists('table_session_items')) return // Tenant without table sessions.
    const rows = await this.tx.query<Row>(`SELECT DISTINCT "pId" FROM ${this.table('table_session_items')} WHERE "idStore"=:store AND ${filter}`, { store: this.storeId, ...params })

    await this.enqueue(rows.map(row => ({ unitType: 'PRODUCT' as const, unitId: String(row.pId) })))
  }

  /** Lo mismo para una cuenta entera: sus líneas de mesa y, si el id es de un pedido en espera, su carrito. */
  private async enqueueSession (sessionId: string): Promise<void> {
    await this.enqueueItems('"sessionId"=:session', { session: sessionId })
    if (!await this.tableExists('pending_sales')) return // Tenant sin lista de espera.
    const [order] = await this.tx.query<Row>(`SELECT "snapshot" FROM ${this.table('pending_sales')} WHERE "idStore"=:store AND "id"=:session`, { store: this.storeId, session: sessionId })

    if (order) await this.enqueue(Array.from(pendingOrderProducts(order.snapshot).keys(), unitId => ({ unitType: 'PRODUCT' as const, unitId })))
  }

  /** Outbox: availability of these units changed (published after commit by the relay). */
  async enqueue (units: readonly InventoryUnitRef[]): Promise<void> {
    if (units.length === 0) return
    await this.tx.exec(`INSERT INTO ${this.table(OUTBOX)} ("eventId","idStore","type","payload","createdAt","publishedAt","attempts")
      VALUES (:id,:store,:type,:payload,:at,NULL,0)`, {
      id: randomUUID(), store: this.storeId, type: INVENTORY_OUTBOX_EVENT, at: new Date().toISOString(),
      payload: JSON.stringify({ units: units.map(unit => ({ unitType: unit.unitType, unitId: unit.unitId })) })
    })
  }
}
