import { createHash, randomUUID } from 'node:crypto'

import { InsufficientStockError } from '@modules/stock/domain/errors/errors'
import { InventoryLotError, parseStockOrigin } from '@modules/stock/domain/inventory-lots'
import { handlesTab, isPersonId } from '@shared/infrastructure/authorization/visibility-scope'

import {
  assertActive, assertVersion, deriveTableStatus, failSession, isActiveSession, lineTotalMinor, mergeSessionFields, optionalText, positiveInt,
  renumberOrders, sameConsumption, sessionTotals, type TableEventType, type TableOperationalStatus, type TableSession, TableSessionError,
type TableSessionItem
} from '../domain/table-session'
import { tableTicket, type TableTicketKind } from '../domain/table-ticket'
import type {
  FloorTableRow, SessionActor, SessionCatalog, SessionRepository, SessionTx, TableActivityEvent, TableActivityPublisher, TableLink
} from './table-sessions.ports'

/** A table served by a tab: its own table first, then the joined ones ("unificar mesas"). */
export interface GroupTable { tableId: string; tableName: string }

/** Replay of the actor's own assignment of a tab it no longer handles (internal signal of write → assign). */
class AssignedAwayReplay extends Error {}

export interface SessionView {
  session: TableSession
  items: TableSessionItem[]
  totals: ReturnType<typeof sessionTotals>
  /** Tables of the tab's group (own table first). Filled by floor/get; mutations may omit it. */
  tables?: GroupTable[]
}

export interface FloorEntry {
  table: FloorTableRow
  status: TableOperationalStatus
  session: SessionView | null
  /** Occupied by a tab the viewer may not see (OWN scope). */
  restricted: boolean
  /** The table is joined to another table's tab ("Unida a Mesa X"); null for a tab's own table. */
  linkedTo: GroupTable | null
}

export interface NewItemInput {
  pId: string
  quantity: number
  extras?: Array<{ exPid: string; quantity: number }> | null
  optionals?: unknown[] | null
  comment?: string | null
  /** Origen elegido de las unidades (`parseStockOrigin`). */
  stockOrigin?: string | null
}

const originOf = (value: unknown): string | null => {
  try { return parseStockOrigin(value) } catch { return failSession('TABLE_SESSION_INVALID_INPUT', 'El origen elegido no es válido') }
}
const MAX_ITEMS_PER_ORDER = 100
/** Upper bound of tables joined in one request and of lines moved in one request. */
const MAX_GROUP_TABLES = 20
const MAX_MOVED_ITEMS = 200
const TABLE_MOVED = 'La mesa cambió mientras tanto. Recarga el salón.'
const ID = /^[\w-]{1,64}$/
/** Distinct, well-formed ids (1..max) or a TABLE_SESSION_INVALID_INPUT error. */
const idList = (value: unknown, max: number, label: string): string[] => {
  if (!Array.isArray(value)) failSession('TABLE_SESSION_INVALID_INPUT', `${label}: lista inválida`)
  const ids = [...new Set((value as unknown[]).map(item => String(item ?? '').trim()))]

  if (ids.length === 0 || ids.length > max || ids.some(id => !ID.test(id))) {
    failSession('TABLE_SESSION_INVALID_INPUT', `${label}: entre 1 y ${max} elementos válidos`)
  }

  return ids
}
const isUniqueViolation = (error: unknown): boolean =>
  /unique|duplicate key|constraint failed|23505/i.test(error instanceof Error ? `${error.name} ${error.message}` : String(error))
const now = (): string => new Date().toISOString()
const requestKeyOf = (value: unknown): string | null => {
  if (value == null || value === '') return null
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_.:-]{8,100}$/.test(value)) {
    failSession('TABLE_SESSION_INVALID_INPUT', 'Referencia de la operación inválida')
  }

  return value as string
}

/**
 * Table session use cases. Every write:
 * 1. runs in ONE transaction with the session row locked,
 * 2. checks state + optimistic version,
 * 3. records an audit event (with the idempotency key, if any),
 * 4. publishes realtime activity ONLY after commit (never on failure).
 * No method touches cash, payments, accounting or stock: a tab is settled by a sale.
 */

/**
 * Active lines must be priced as the catalog prices them now (the sale prices from the
 * catalog). A product or extra no longer active cannot be priced: void it or reactivate it.
 * @param items - Tab lines.
 * @param currentPrice - Current product price (minor units), null if inactive.
 * @param currentExtraPrice - Current extra price (minor units), null if inactive.
 */
async function assertCurrentPrices (
  items: readonly TableSessionItem[],
  currentPrice: (pId: string) => Promise<string | null>,
  currentExtraPrice: (pId: string, exPid: string) => Promise<string | null>,
  currentTaxKey?: (pId: string) => Promise<string | null>
): Promise<void> {
  for (const item of items.filter(candidate => candidate.status === 'ACTIVE')) {
    const price = await currentPrice(item.pId)

    if (price === null) {
      failSession('TABLE_SESSION_PRODUCT_INACTIVE', `${item.productName} ya no está activo en el catálogo. Actívalo o anúlalo de la cuenta antes de cobrar.`)
    }
    if (price !== item.unitPriceMinor) {
      failSession('TABLE_SESSION_PRICES_CHANGED', `El precio de ${item.productName} cambió desde que se agregó. Actualiza los precios de la cuenta antes de cobrar.`)
    }
    // TBL-2: same treatment as a price change. The sale taxes with the category in force when it is
    // charged; a change (taxCode / price includes tax) is reviewed by repricing the tab first.
    // Lines without a recorded category (added before it was stored) are not compared.
    if (currentTaxKey && item.taxKey != null && await currentTaxKey(item.pId) !== item.taxKey) {
      failSession('TABLE_SESSION_TAX_CHANGED', `La categoría de impuesto de ${item.productName} cambió desde que se agregó. Actualiza los precios de la cuenta antes de cobrar.`)
    }
    for (const extra of item.extras) {
      const extraPrice = await currentExtraPrice(item.pId, extra.exPid)

      if (extraPrice === null) {
        failSession('TABLE_SESSION_PRODUCT_INACTIVE', `El extra ${extra.name} ya no está activo. Actívalo o anula la línea de la cuenta antes de cobrar.`)
      }
      if (extraPrice !== extra.unitPriceMinor) {
        failSession('TABLE_SESSION_PRICES_CHANGED', `El precio del extra ${extra.name} cambió desde que se agregó. Actualiza los precios de la cuenta antes de cobrar.`)
      }
    }
  }
}

/** The unique request key of the event is what tells a first print from a copy, on any device. */
const printedOrderKey = (sessionId: string, orderNumber?: number | null): string => `print:${sessionId}:${orderNumber}`

export class TableSessionService {
  constructor (
    private readonly storeId: string,
    private readonly repository: SessionRepository,
    private readonly catalog: SessionCatalog,
    private readonly activity: TableActivityPublisher
  ) {}

  /* ------------------------------ reads ------------------------------ */

  /**
   * Whole floor (occupancy is public to floor staff). With OWN scope, tabs handled by someone else
   * come back `restricted` and without their detail (no session id, items, customer or amounts).
   */
  async floor (actor?: SessionActor): Promise<FloorEntry[]> {
    return this.repository.read(async tx => {
      const [tables, sessions] = await Promise.all([tx.listTables(), tx.listActiveSessions()])
      const [items, links] = await Promise.all([
        tx.listItems(sessions.map(session => session.sessionId)),
        tx.listLinks(sessions.map(session => session.sessionId))
      ])
      const byTable = new Map(sessions.map(session => [session.tableId, session]))
      const bySession = new Map(sessions.map(session => [session.sessionId, session]))
      const names = new Map(tables.map(table => [table.tableId, table.tableName]))
      const linkByTable = new Map(links.map(link => [link.tableId, link]))
      const groupOf = (session: TableSession): GroupTable[] => groupTablesOf(session, links, names)

      return tables.map(table => {
        // A joined table shows (and opens) the tab of its group.
        const link = linkByTable.get(table.tableId)
        const host = link ? bySession.get(link.sessionId) ?? null : null
        const session = byTable.get(table.tableId) ?? host
        const restricted = session !== null && !this.handles(session, actor)

        return {
          table,
          status: deriveTableStatus(table.tableState, session),
          session: session && !restricted ? { ...this.view(session, items), tables: groupOf(session) } : null,
          restricted,
          linkedTo: host ? { tableId: host.tableId, tableName: names.get(host.tableId) ?? 'Mesa' } : null
        }
      })
    })
  }

  async get (sessionId: string, actor?: SessionActor): Promise<SessionView | null> {
    return this.repository.read(async tx => {
      const session = await tx.findSession(sessionId)

      if (!session) return null
      // Direct access by id (anti-IDOR): another employee's tab is not readable with OWN scope.
      this.assertHandles(session, actor)

      return { ...this.view(session, await tx.listItems([session.sessionId])), tables: await this.tablesOf(tx, session) }
    })
  }

  async history (tableId: string | null, limit = 20, actor?: SessionActor): Promise<SessionView[]> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit) || 20, 1), 100)

    return this.repository.read(async tx => {
      // OWN filters in the query: filtering after LIMIT would hide older own tabs behind newer foreign ones.
      const handler = actor?.scope === 'OWN' ? actor.id : null
      const sessions = (await tx.listHistory(tableId, safeLimit, handler)).filter(session => this.handles(session, actor))
      const items = await tx.listItems(sessions.map(session => session.sessionId))

      return sessions.map(session => this.view(session, items))
    })
  }

  /** Pre-bill ("precuenta") or kitchen order ("comanda") of an ACTIVE tab, ready for the receipt printer. */
  async ticket (sessionId: string, kind: TableTicketKind, orderNumber?: number | null, actor?: SessionActor) {
    return this.repository.read(async tx => {
      const session = await tx.findSession(sessionId)

      assertActive(session)
      this.assertHandles(session, actor)
      const [table, items, group] = await Promise.all([tx.findTable(session.tableId), tx.listItems([session.sessionId]), this.tablesOf(tx, session)])
      // A grouped tab prints every table it serves: "Mesa 3 + Mesa 4".
      const tableName = group.length > 1 ? group.map(entry => entry.tableName).join(' + ') : table?.tableName ?? 'Mesa'
      const copy = kind === 'KITCHEN_ORDER' && await tx.findEventByRequestKey(printedOrderKey(session.sessionId, orderNumber)) !== null

      return tableTicket({ kind, tableName, section: table?.section ?? null, session, items, orderNumber, copy })
    })
  }

  /** Records that a kitchen order came out of the printer (once): the next print of it is marked as a copy. */
  async markOrderPrinted (sessionId: string, orderNumber: number, actor: SessionActor): Promise<void> {
    await this.repository.transaction(async tx => {
      const session = await tx.lockSession(sessionId)
      const key = printedOrderKey(sessionId, orderNumber)

      if (!session || await tx.findEventByRequestKey(key)) return
      await tx.insertEvent(this.event(session, 'TABLE_ORDER_PRINTED', actor, key, { orderNumber }))
    })
  }

  /* ------------------------------ writes ----------------------------- */

  async open (input: { tableId: string; guests?: number | null; clientId?: string | null; note?: string | null; requestKey?: string | null },
    actor: SessionActor): Promise<SessionView> {
    const requestKey = requestKeyOf(input.requestKey)
    const guests = input.guests == null ? null : positiveInt(input.guests, 'Comensales', 99)
    const note = optionalText(input.note, 'Nota')
    const clientId = optionalText(input.clientId, 'Cliente', 36)

    return this.write(requestKey, async tx => {
      // Lock first: a concurrent deactivation waits (or we see it) — never an open tab on an inactive table.
      await tx.lockTable(input.tableId)
      const table = await tx.findTable(input.tableId)

      if (!table) failSession('TABLE_NOT_FOUND', 'La mesa no existe')
      if (Number(table!.tableState) === 0) failSession('TABLE_INACTIVE', 'La mesa está desactivada')
      if (await tx.findActiveByTable(table!.tableId)) failSession('TABLE_ALREADY_OPEN', 'La mesa ya tiene una cuenta abierta')
      await this.assertNotLinked(tx, table!)
      await this.assertClient(tx, clientId)

      const at = now()
      const session: TableSession = {
        sessionId: randomUUID(), idStore: this.storeId, tableId: table!.tableId, status: 'OPEN',
        guests, clientId, note, version: 1, nextOrderNumber: 1, saleId: null, saleReference: null, settledTotal: null,
        cancelReason: null, openedBy: actor.id, assignedTo: actor.id, openedAt: at, updatedAt: at, closedBy: null, closedAt: null
      }

      try {
        await tx.insertSession(session)
      } catch (error) {
        // The partial unique index is the final guarantee against two concurrent openings.
        if (/unique|duplicate|constraint/i.test(error instanceof Error ? error.message : String(error))) {
          failSession('TABLE_ALREADY_OPEN', 'La mesa ya tiene una cuenta abierta')
        }
        throw error
      }

      return { session, items: [], event: this.event(session, 'TABLE_SESSION_OPENED', actor, requestKey, { guests }) }
    }, { types: ['TABLE_SESSION_OPENED'], actor, content: { tableId: input.tableId, guests, clientId, note } })
  }

  async addItems (input: { sessionId: string; expectedVersion?: number | null; items: NewItemInput[]; requestKey?: string | null },
    actor: SessionActor): Promise<SessionView> {
    const requestKey = requestKeyOf(input.requestKey)

    if (!Array.isArray(input.items) || input.items.length === 0) failSession('TABLE_SESSION_INVALID_INPUT', 'Agrega al menos un producto')
    if (input.items.length > MAX_ITEMS_PER_ORDER) failSession('TABLE_SESSION_INVALID_INPUT', `Máximo ${MAX_ITEMS_PER_ORDER} líneas por pedido`)

    // Catalog prices are read first and snapshotted; the sale re-validates them when the tab is settled.
    const priced: Array<{
      product: { pId: string; name: string; unitPriceMinor: string; taxKey?: string | null }
      quantity: number
      extras: Awaited<ReturnType<SessionCatalog['extras']>>
      optionals: unknown[]
      comment: string | null
      stockOrigin: string | null
    }> = []

    for (const raw of input.items) {
      const quantity = positiveInt(raw.quantity, 'Cantidad')
      const product = await this.catalog.product(String(raw.pId))

      if (!product) failSession('TABLE_PRODUCT_UNAVAILABLE', 'Uno de los productos ya no está disponible')
      const selections = (raw.extras ?? []).filter(extra => Number(extra?.quantity) > 0)
        .map(extra => ({ exPid: String(extra.exPid), quantity: positiveInt(extra.quantity, 'Cantidad del extra') }))
      const extras = await this.catalog.extras(product!.pId, selections)
      const optionals = Array.isArray(raw.optionals) ? raw.optionals : []

      // Optionals are free choices (no price in the tab); kept bounded since they are client JSON.
      if (JSON.stringify(optionals).length > 5000) failSession('TABLE_SESSION_INVALID_INPUT', 'Demasiadas opciones en un producto')
      priced.push({ product: product!, quantity, extras, optionals, comment: optionalText(raw.comment, 'Observación'), stockOrigin: originOf(raw.stockOrigin) })
    }

    return this.write(requestKey, async tx => {
      // Lock order shared with the sale: inventory units first, then the tab.
      await tx.lockUnits(priced.map(line => ({ pId: line.product.pId, quantity: line.quantity, extras: line.extras })))
      const session = await tx.lockSession(input.sessionId)

      this.assertHandles(session, actor)
      assertActive(session)
      assertVersion(session, input.expectedVersion)
      const at = now()
      const orderNumber = session.nextOrderNumber
      const items: TableSessionItem[] = priced.map(line => ({
        itemId: randomUUID(), sessionId: session.sessionId, orderNumber, pId: line.product.pId, productName: line.product.name,
        quantity: line.quantity, unitPriceMinor: line.product.unitPriceMinor, taxKey: line.product.taxKey ?? null,
        lineTotalMinor: lineTotalMinor(BigInt(line.product.unitPriceMinor), line.quantity, line.extras).toString(),
        extras: line.extras, optionals: line.optionals, comment: line.comment, status: 'ACTIVE',
        addedBy: actor.id, addedAt: at, voidedBy: null, voidedAt: null, voidReason: null
      }))

      await tx.insertItems(items)
      // Sending the order commits its units (atomic with the order: no reservation, no order).
      await tx.reserveItems({
        sessionId: session.sessionId,
        tableId: session.tableId,
        actorId: actor.id,
        items: items.map((item, index) => ({ itemId: item.itemId, pId: item.pId, quantity: item.quantity, stockOrigin: priced[index].stockOrigin, extras: item.extras.map(extra => ({ exPid: extra.exPid, quantity: extra.quantity })) }))
      })
      // Adding to a tab whose bill was requested reopens it: the bill is no longer accurate.
      const next = this.bump(session, { nextOrderNumber: orderNumber + 1, status: 'OPEN' })

      await tx.updateSession(next)

      return { session: next, items: await tx.listItems([next.sessionId]), event: this.event(next, 'TABLE_ORDER_ADDED', actor, requestKey, { orderNumber, lines: items.length }) }
    }, { types: ['TABLE_ORDER_ADDED'], sessionId: input.sessionId, actor, content: input.items })
  }

  async voidItem (input: { sessionId: string; expectedVersion?: number | null; itemId: string; reason: string; requestKey?: string | null },
    actor: SessionActor): Promise<SessionView> {
    const requestKey = requestKeyOf(input.requestKey)
    const reason = optionalText(input.reason, 'Motivo')

    if (!reason) failSession('TABLE_SESSION_REASON_REQUIRED', 'Indica el motivo de la anulación')

    return this.write(requestKey, async tx => {
      const session = await tx.lockSession(input.sessionId)

      this.assertHandles(session, actor)
      assertActive(session)
      assertVersion(session, input.expectedVersion)
      const items = await tx.listItems([session.sessionId])
      const item = items.find(candidate => candidate.itemId === input.itemId)

      if (!item || item.status !== 'ACTIVE') failSession('TABLE_ITEM_NOT_FOUND', 'El producto ya no está en la cuenta')
      const at = now()

      await tx.voidItem(item!.itemId, session.sessionId, actor.id, at, reason!)
      // Not consumed yet (the tab is unpaid): its units go back to available.
      await tx.releaseItems([item!.itemId])
      const next = this.bump(session, { status: 'OPEN' })

      await tx.updateSession(next)

      return { session: next, items: await tx.listItems([next.sessionId]), event: this.event(next, 'TABLE_SESSION_UPDATED', actor, requestKey, { voidedItemId: item!.itemId, reason }) }
    }, { types: ['TABLE_SESSION_UPDATED'], sessionId: input.sessionId, actor, content: { voidItemId: input.itemId, reason } })
  }

  async update (input: { sessionId: string; expectedVersion?: number | null; guests?: number | null; clientId?: string | null; note?: string | null; requestKey?: string | null },
    actor: SessionActor): Promise<SessionView> {
    const requestKey = requestKeyOf(input.requestKey)
    const changes: Partial<TableSession> = {}

    if (input.guests !== undefined) changes.guests = input.guests == null ? null : positiveInt(input.guests, 'Comensales', 99)
    if (input.clientId !== undefined) changes.clientId = optionalText(input.clientId, 'Cliente', 36)
    if (input.note !== undefined) changes.note = optionalText(input.note, 'Nota')

    return this.write(requestKey, async tx => {
      const session = await tx.lockSession(input.sessionId)

      this.assertHandles(session, actor)
      assertActive(session)
      assertVersion(session, input.expectedVersion)
      if (changes.clientId !== session.clientId) await this.assertClient(tx, changes.clientId ?? null)
      const next = this.bump(session, changes)

      await tx.updateSession(next)

      return { session: next, items: await tx.listItems([next.sessionId]), event: this.event(next, 'TABLE_SESSION_UPDATED', actor, requestKey, { fields: Object.keys(changes) }) }
    }, { types: ['TABLE_SESSION_UPDATED'], sessionId: input.sessionId, actor, content: { update: changes } })
  }

  async requestBill (input: { sessionId: string; expectedVersion?: number | null; requestKey?: string | null }, actor: SessionActor): Promise<SessionView> {
    return this.setStatus(input, actor, 'PAYMENT_PENDING', 'TABLE_PAYMENT_REQUESTED')
  }

  async reopen (input: { sessionId: string; expectedVersion?: number | null; requestKey?: string | null }, actor: SessionActor): Promise<SessionView> {
    return this.setStatus(input, actor, 'OPEN', 'TABLE_SESSION_UPDATED')
  }

  async transfer (input: { sessionId: string; expectedVersion?: number | null; toTableId: string; requestKey?: string | null },
    actor: SessionActor): Promise<SessionView> {
    const requestKey = requestKeyOf(input.requestKey)

    return this.write(requestKey, async tx => {
      const current = await tx.findSession(input.sessionId)

      assertActive(current)
      // Tables first, in a stable order (as joinTables / moveItems / unlinkTable): no deadlock between them.
      for (const tableId of [...new Set([current.tableId, input.toTableId])].sort()) await tx.lockTable(tableId)
      const session = await tx.lockSession(input.sessionId)

      this.assertHandles(session, actor)
      assertActive(session)
      assertVersion(session, input.expectedVersion)
      if (session.tableId !== current.tableId) failSession('TABLE_SESSION_VERSION_CONFLICT', TABLE_MOVED)
      if (session.tableId === input.toTableId) failSession('TABLE_SESSION_INVALID_INPUT', 'Elige una mesa distinta')
      const target = await tx.findTable(input.toTableId)

      if (!target) failSession('TABLE_NOT_FOUND', 'La mesa destino no existe')
      if (Number(target!.tableState) === 0) failSession('TABLE_INACTIVE', 'La mesa destino está desactivada')
      if (await tx.findActiveByTable(target!.tableId)) failSession('TABLE_ALREADY_OPEN', 'La mesa destino ya tiene una cuenta abierta')
      await this.assertNotLinked(tx, target!)
      const fromTableId = session.tableId
      const next = this.bump(session, { tableId: target!.tableId })

      try {
        await tx.updateSession(next)
        // Same reservations, new table: nothing is released nor reserved twice.
        await tx.moveSession(next.sessionId, next.tableId)
      } catch (error) {
        if (/unique|duplicate|constraint/i.test(error instanceof Error ? error.message : String(error))) {
          failSession('TABLE_ALREADY_OPEN', 'La mesa destino ya tiene una cuenta abierta')
        }
        throw error
      }

      return { session: next, items: await tx.listItems([next.sessionId]), event: this.event(next, 'TABLE_SESSION_TRANSFERRED', actor, requestKey, { fromTableId, toTableId: next.tableId }) }
    }, { types: ['TABLE_SESSION_TRANSFERRED'], sessionId: input.sessionId, actor, content: { toTableId: input.toTableId } })
  }

  /**
   * "Unificar mesas": joins tables to this tab. A free table is linked to it; a table with its own
   * tab is merged: its lines (with their stock reservations, as they are) move here renumbered after
   * this tab's orders, that tab ends MERGED and its table (and any table it had joined) is linked.
   * No stock is released or reserved and no accounting is written: the group is charged once.
   * `expectedVersions` (sessionId → version) guards each merged tab against a concurrent change.
   */
  async joinTables (input: {
    sessionId: string
    expectedVersion?: number | null
    tableIds: string[]
    expectedVersions?: Record<string, number> | null
    requestKey?: string | null
  }, actor: SessionActor): Promise<SessionView> {
    const requestKey = requestKeyOf(input.requestKey)
    const tableIds = idList(input.tableIds, MAX_GROUP_TABLES, 'Mesas')

    return this.write(requestKey, async tx => {
      const current = await tx.findSession(input.sessionId)

      assertActive(current)
      if (!(await tx.linksAvailable())) {
        failSession('TABLE_GROUPS_UNAVAILABLE', 'Unir mesas no está disponible: falta actualizar la base de datos de la tienda.')
      }
      // Tables first, in a stable order: two concurrent joins over the same tables never deadlock.
      for (const tableId of [...new Set([current.tableId, ...tableIds])].sort()) await tx.lockTable(tableId)
      const target = await tx.lockSession(input.sessionId)

      this.assertHandles(target, actor)
      assertActive(target)
      assertVersion(target, input.expectedVersion)
      if (target.tableId !== current.tableId) failSession('TABLE_SESSION_VERSION_CONFLICT', TABLE_MOVED)
      const own = await tx.listLinks([target.sessionId])
      const sources: TableSession[] = []
      const joined: FloorTableRow[] = []

      for (const tableId of tableIds) {
        const table = await tx.findTable(tableId)

        if (!table) failSession('TABLE_NOT_FOUND', 'Una de las mesas no existe')
        const name = table!.tableName

        if (tableId === target.tableId || own.some(link => link.tableId === tableId)) {
          failSession('TABLE_GROUP_INVALID', `${name} ya es parte de esta cuenta`)
        }
        if (Number(table!.tableState) === 0) failSession('TABLE_INACTIVE', `${name} está desactivada`)
        await this.assertNotLinked(tx, table!)
        const active = await tx.findActiveByTable(tableId)

        if (active) {
          const source = await tx.lockSession(active.sessionId)

          this.assertHandles(source, actor)
          assertActive(source)
          // Re-read under its lock: a concurrent transfer may have taken that tab to another table.
          if (source.tableId !== tableId) failSession('TABLE_SESSION_VERSION_CONFLICT', TABLE_MOVED)
          const expected = input.expectedVersions?.[source.sessionId]

          if (expected != null) assertVersion(source, expected)
          sources.push(source)
        }
        joined.push(table!)
      }

      const at = now()
      let nextOrderNumber = target.nextOrderNumber
      let movedLines = 0
      const extra: SessionEventDraft[] = []
      // Audit: which lines came from each tab and how their orders were renumbered (old → new).
      const origins: Array<{ sessionId: string; tableId: string; itemIds: string[]; orderMap: Record<string, number> }> = []

      for (const source of sources) {
        const items = await tx.listItems([source.sessionId])
        const renumbered = renumberOrders(nextOrderNumber, items)

        await tx.moveItems(items.map(item => item.itemId), source.sessionId, target.sessionId, renumbered.orderMap)
        // Reservations follow their lines unchanged: available stock does not move.
        await tx.moveReservations(items.filter(item => item.status === 'ACTIVE').map(item => item.itemId), source.sessionId, target.sessionId, target.tableId)
        // Tables that tab had joined follow it into this group.
        await tx.moveLinks(source.sessionId, target.sessionId)
        nextOrderNumber = renumbered.nextOrderNumber
        movedLines += items.filter(item => item.status === 'ACTIVE').length
        const merged = this.bump(source, { status: 'MERGED', mergedIntoSessionId: target.sessionId, closedBy: actor.id, closedAt: at })

        await tx.updateSession(merged)
        const origin = { sessionId: source.sessionId, tableId: source.tableId, itemIds: items.map(item => item.itemId), orderMap: Object.fromEntries(renumbered.orderMap) }

        origins.push(origin)
        extra.push(this.event(merged, 'TABLE_SESSIONS_MERGED', actor, null, {
          mergedInto: target.sessionId, toTableId: target.tableId, lines: items.length, clientId: source.clientId,
          itemIds: origin.itemIds, orderMap: origin.orderMap
        }))
      }
      for (const table of joined) {
        try {
          await tx.insertLink({ linkId: randomUUID(), sessionId: target.sessionId, tableId: table.tableId, linkedBy: actor.id, linkedAt: at })
        } catch (error) {
          // The partial unique index is the final guarantee against a table joined to two groups.
          if (isUniqueViolation(error)) failSession('TABLE_LINKED', `${table.tableName} ya está unida a otra cuenta`)
          throw error
        }
        extra.push(this.event({ ...target, tableId: table.tableId }, 'TABLE_LINKED', actor, null, { hostTableId: target.tableId }))
      }

      const header = mergeSessionFields(target, sources)
      const next = this.bump(target, { ...header, nextOrderNumber })

      await tx.updateSession(next)
      const type: TableEventType = sources.length > 0 ? 'TABLE_SESSIONS_MERGED' : 'TABLE_LINKED'

      return {
        session: next,
        items: await tx.listItems([next.sessionId]),
        event: this.event(next, type, actor, requestKey, {
          tableIds: joined.map(table => table.tableId),
          mergedSessionIds: sources.map(source => source.sessionId),
          origins,
          movedLines,
          // A requested bill is no longer valid once lines are added: reprint it.
          reopened: target.status === 'PAYMENT_PENDING' && next.status === 'OPEN'
        }),
        extra
      }
    }, { types: ['TABLE_SESSIONS_MERGED', 'TABLE_LINKED'], sessionId: input.sessionId, actor, content: { tableIds: [...tableIds].sort() } })
  }

  /** Frees a table joined to this tab. The tab's own table cannot be removed (transfer the tab instead). */
  async unlinkTable (input: { sessionId: string; expectedVersion?: number | null; tableId: string; requestKey?: string | null },
    actor: SessionActor): Promise<SessionView> {
    const requestKey = requestKeyOf(input.requestKey)
    const [tableId] = idList([input.tableId], 1, 'Mesa')

    return this.write(requestKey, async tx => {
      await tx.lockTable(tableId)
      const session = await tx.lockSession(input.sessionId)

      this.assertHandles(session, actor)
      assertActive(session)
      assertVersion(session, input.expectedVersion)
      if (tableId === session.tableId) {
        failSession('TABLE_GROUP_INVALID', 'La mesa principal no se puede separar del grupo; traslada la cuenta si quieres cambiarla')
      }
      if (!(await tx.listLinks([session.sessionId])).some(link => link.tableId === tableId)) {
        failSession('TABLE_GROUP_INVALID', 'Esa mesa no está unida a esta cuenta')
      }
      const at = now()

      await tx.closeLinks(session.sessionId, at, tableId)
      const next = this.bump(session, {})

      await tx.updateSession(next)

      return {
        session: next,
        items: await tx.listItems([next.sessionId]),
        event: this.event(next, 'TABLE_UNLINKED', actor, requestKey, { tableId }),
        extra: [this.event({ ...next, tableId }, 'TABLE_UNLINKED', actor, null, { hostTableId: next.tableId })]
      }
    }, { types: ['TABLE_UNLINKED'], sessionId: input.sessionId, actor, content: { tableId } })
  }

  /**
   * "Separar": moves active lines of this tab to another table. If that table has a tab (or is joined
   * to one) the lines go into it; if it is free a new tab is opened there for the same handler.
   * Reservations follow the lines unchanged. A requested bill on either side is no longer valid.
   * `newSaleBlocked`: message when the store may not start a new sale (subscription); only a free table needs one.
   */
  async moveItems (input: { sessionId: string; expectedVersion?: number | null; itemIds: string[]; toTableId: string; requestKey?: string | null },
    actor: SessionActor, newSaleBlocked: string | null = null): Promise<SessionView> {
    const requestKey = requestKeyOf(input.requestKey)
    const itemIds = idList(input.itemIds, MAX_MOVED_ITEMS, 'Líneas')
    const [toTableId] = idList([input.toTableId], 1, 'Mesa destino')

    return this.write(requestKey, async tx => {
      const current = await tx.findSession(input.sessionId)

      assertActive(current)
      // A destination joined to a group: that tab's main table is locked too, so the two tabs are
      // only locked after every table involved, in a stable order (no deadlock with a reverse move).
      const groupLink = await tx.findActiveLink(toTableId)
      const group = groupLink ? await tx.findSession(groupLink.sessionId) : null

      for (const tableId of [...new Set([current.tableId, toTableId, ...(group ? [group.tableId] : [])])].sort()) await tx.lockTable(tableId)
      const source = await tx.lockSession(input.sessionId)

      this.assertHandles(source, actor)
      assertActive(source)
      assertVersion(source, input.expectedVersion)
      if (source.tableId !== current.tableId) failSession('TABLE_SESSION_VERSION_CONFLICT', TABLE_MOVED)
      const own = await tx.listLinks([source.sessionId])

      if (toTableId === source.tableId || own.some(link => link.tableId === toTableId)) {
        failSession('TABLE_ITEMS_INVALID', 'Elige una mesa que no sea parte de esta cuenta')
      }
      const table = await tx.findTable(toTableId)

      if (!table) failSession('TABLE_NOT_FOUND', 'La mesa destino no existe')
      if (Number(table!.tableState) === 0) failSession('TABLE_INACTIVE', 'La mesa destino está desactivada')

      const items = await tx.listItems([source.sessionId])
      const selected = items.filter(item => item.status === 'ACTIVE' && itemIds.includes(item.itemId))

      if (selected.length !== itemIds.length) {
        failSession('TABLE_ITEMS_INVALID', 'Algunas líneas ya no están activas en la cuenta. Recarga e inténtalo de nuevo.')
      }

      // Destination: the tab of that table, or of the group it is joined to, or a new one.
      const link = await tx.findActiveLink(toTableId)
      const found = link ? await tx.findSession(link.sessionId) : await tx.findActiveByTable(toTableId)
      const at = now()
      let destination: TableSession
      let opened = false

      if (found) {
        destination = await tx.lockSession(found.sessionId) as TableSession
        this.assertHandles(destination, actor)
        assertActive(destination)
        // Re-read under its lock: a concurrent transfer / join may have moved that tab or the link meanwhile.
        if (link ? link.sessionId !== groupLink?.sessionId || destination.tableId !== group?.tableId : destination.tableId !== toTableId) {
          failSession('TABLE_SESSION_VERSION_CONFLICT', TABLE_MOVED)
        }
      } else {
        // Decided under the table locks: a tab opened now is a new sale.
        if (newSaleBlocked) failSession('LICENSE_REQUIRED', newSaleBlocked)
        destination = {
          sessionId: randomUUID(), idStore: this.storeId, tableId: table!.tableId, status: 'OPEN',
          guests: null, clientId: null, note: null, version: 1, nextOrderNumber: 1, saleId: null, saleReference: null, settledTotal: null,
          cancelReason: null, openedBy: actor.id, assignedTo: isPersonId(source.assignedTo) ? source.assignedTo : source.openedBy, openedAt: at, updatedAt: at, closedBy: null, closedAt: null
        }
        try {
          await tx.insertSession(destination)
        } catch (error) {
          if (isUniqueViolation(error)) failSession('TABLE_ALREADY_OPEN', 'La mesa destino acaba de abrir una cuenta. Inténtalo de nuevo.')
          throw error
        }
        opened = true
      }

      const renumbered = renumberOrders(destination.nextOrderNumber, selected)
      const ids = selected.map(item => item.itemId)

      await tx.moveItems(ids, source.sessionId, destination.sessionId, renumbered.orderMap)
      await tx.moveReservations(ids, source.sessionId, destination.sessionId, destination.tableId)
      const reopen = (session: TableSession): Partial<TableSession> => (session.status === 'PAYMENT_PENDING' ? { status: 'OPEN' } : {})
      const nextDestination = opened
        ? { ...destination, nextOrderNumber: renumbered.nextOrderNumber }
        : this.bump(destination, { nextOrderNumber: renumbered.nextOrderNumber, ...reopen(destination) })

      await tx.updateSession(nextDestination)
      const next = this.bump(source, reopen(source))

      await tx.updateSession(next)

      const payload = { fromSessionId: source.sessionId, toSessionId: nextDestination.sessionId, toTableId: nextDestination.tableId, itemIds: ids, opened }

      return {
        session: next,
        items: await tx.listItems([next.sessionId]),
        event: this.event(next, 'TABLE_ITEMS_MOVED', actor, requestKey, payload),
        extra: [this.event(nextDestination, opened ? 'TABLE_SESSION_OPENED' : 'TABLE_ITEMS_MOVED', actor, null, payload)]
      }
    }, { types: ['TABLE_ITEMS_MOVED'], sessionId: input.sessionId, actor, content: { itemIds: [...itemIds].sort(), toTableId } })
  }

  /**
   * Hands a tab to another employee (shift change, re-assignment). Only its current handler or
   * someone with full scope may do it; the tab, its lines and its reservations do not change, only
   * the operational handler. `assignee` must be an active member of the store (checked by the caller).
   */
  async assign (input: { sessionId: string; expectedVersion?: number | null; assignee: string; requestKey?: string | null },
    actor: SessionActor): Promise<SessionView | null> {
    const requestKey = requestKeyOf(input.requestKey)
    const assignee = String(input.assignee ?? '').trim()

    if (!/^[a-zA-Z0-9_.:-]{1,100}$/.test(assignee)) failSession('TABLE_SESSION_INVALID_INPUT', 'Elige un empleado válido')

    return this.write(requestKey, async tx => {
      const session = await tx.lockSession(input.sessionId)

      assertActive(session)
      this.assertHandles(session, actor)
      assertVersion(session, input.expectedVersion)
      // Same rule as handlesTab: a non-person assignee falls back to who opened it.
      const fromAssignee = (isPersonId(session.assignedTo) ? session.assignedTo : session.openedBy).trim()

      if (fromAssignee === assignee) failSession('TABLE_SESSION_INVALID_INPUT', 'La cuenta ya está asignada a ese empleado')
      const next = this.bump(session, { assignedTo: assignee })

      await tx.updateSession(next)
      await tx.touchSession(next.sessionId)

      return { session: next, items: await tx.listItems([next.sessionId]), event: this.event(next, 'TABLE_SESSION_ASSIGNED', actor, requestKey, { fromAssignee, toAssignee: assignee }) }
    }, { types: ['TABLE_SESSION_ASSIGNED'], sessionId: input.sessionId, actor, content: { assignee } }).catch(error => {
      // Replay of an applied hand-over: success without the tab (null), see write().
      if (error instanceof AssignedAwayReplay) return null
      throw error
    })
  }

  /**
   * Updates every active item of the tab to the CURRENT catalog price (products and extras),
   * so a tab whose prices changed can be charged. Requires tables.approve; the previous and
   * new totals are audited. Unavailable products must be voided instead.
   */
  async reprice (input: { sessionId: string; expectedVersion?: number | null; requestKey?: string | null }, actor: SessionActor): Promise<SessionView> {
    const requestKey = requestKeyOf(input.requestKey)
    const current = await this.get(input.sessionId)

    if (!current) failSession('TABLE_SESSION_NOT_FOUND', 'La cuenta de la mesa no existe')
    const repriced = new Map<string, { unitPriceMinor: string; taxKey: string | null; extras: TableSessionItem['extras'] }>()

    for (const item of current!.items.filter(candidate => candidate.status === 'ACTIVE')) {
      const product = await this.catalog.product(item.pId)

      if (!product) failSession('TABLE_PRODUCT_UNAVAILABLE', `${item.productName} ya no está disponible: anúlalo de la cuenta`)
      const extras = await this.catalog.extras(item.pId, item.extras.map(extra => ({ exPid: extra.exPid, quantity: extra.quantity })))

      repriced.set(item.itemId, { unitPriceMinor: product!.unitPriceMinor, taxKey: product!.taxKey ?? null, extras })
    }

    return this.write(requestKey, async tx => {
      const session = await tx.lockSession(input.sessionId)

      this.assertHandles(session, actor)
      assertActive(session)
      assertVersion(session, input.expectedVersion)
      const items = await tx.listItems([session.sessionId])
      const before = sessionTotals(session, items).consumedMinor

      for (const item of items.filter(candidate => candidate.status === 'ACTIVE')) {
        const price = repriced.get(item.itemId)

        // Added by someone else after the prices were read: the version check already failed.
        if (!price) failSession('TABLE_SESSION_VERSION_CONFLICT', 'La cuenta cambió. Vuelve a intentarlo.')
        await tx.updateItemPrice(item.itemId, session.sessionId, price!.unitPriceMinor,
          lineTotalMinor(BigInt(price!.unitPriceMinor), item.quantity, price!.extras).toString(), price!.extras, price!.taxKey)
      }
      const next = this.bump(session, {})

      await tx.updateSession(next)
      const updated = await tx.listItems([next.sessionId])

      return {
        session: next,
        items: updated,
        event: this.event(next, 'TABLE_SESSION_UPDATED', actor, requestKey, {
          repriced: true, previousTotalMinor: before.toString(), totalMinor: sessionTotals(next, updated).consumedMinor.toString()
        })
      }
    }, { types: ['TABLE_SESSION_UPDATED'], sessionId: input.sessionId, actor, content: { reprice: true } })
  }

  /**
   * Cancels a tab without charging it. With active consumption it requires the
   * `canApprove` grant (tables.approve) and a reason; it is audited either way.
   */
  async cancel (input: { sessionId: string; expectedVersion?: number | null; reason?: string | null; requestKey?: string | null },
    actor: SessionActor, grants: { canApprove: boolean }): Promise<SessionView> {
    const requestKey = requestKeyOf(input.requestKey)
    const reason = optionalText(input.reason, 'Motivo')

    return this.write(requestKey, async tx => {
      const session = await tx.lockSession(input.sessionId)

      this.assertHandles(session, actor)
      assertActive(session)
      assertVersion(session, input.expectedVersion)
      const items = await tx.listItems([session.sessionId])
      const totals = sessionTotals(session, items)

      if (totals.consumedMinor > BigInt(0) || totals.itemCount > 0) {
        if (!grants.canApprove) failSession('TABLE_SESSION_HAS_BALANCE', 'La cuenta tiene consumos: cóbrala o pide autorización para cancelarla')
        if (!reason) failSession('TABLE_SESSION_REASON_REQUIRED', 'Indica el motivo para cancelar una cuenta con consumos')
      }
      const at = now()
      const next = this.bump(session, { status: 'CANCELLED', cancelReason: reason, closedBy: actor.id, closedAt: at })

      await tx.updateSession(next)
      await tx.releaseSession(next.sessionId)
      // Its joined tables are freed with it (same transaction).
      const links = await tx.listLinks([next.sessionId])

      await tx.closeLinks(next.sessionId, at)

      return {
        session: next,
        items,
        event: this.event(next, 'TABLE_SESSION_CANCELLED', actor, requestKey, { reason, pendingMinor: totals.pendingMinor.toString() }),
        extra: links.map(link => this.event({ ...next, tableId: link.tableId }, 'TABLE_UNLINKED', actor, null, { reason: 'CANCELLED' }))
      }
    }, { types: ['TABLE_SESSION_CANCELLED'], sessionId: input.sessionId, actor, content: { reason } })
  }

  /**
   * Settles the tab inside the SALE transaction (called by RegisterSaleUseCase through
   * its port): locks the session, checks table, state, version, that the sale lines are
   * exactly the tab's consumption and that catalog prices did not change, then closes it.
   */
  /**
   * Runs at the START of a charge, before the sale prices its lines from the catalog:
   * the tab must be active, belong to the table and still match current prices and active
   * products. Otherwise the sale would fail later with a generic total mismatch.
   */
  static async assertChargeable (tx: SessionTx, input: {
    sessionId: string
    tableId: string
    currentPrice: (pId: string) => Promise<string | null>
    currentExtraPrice: (pId: string, exPid: string) => Promise<string | null>
    currentTaxKey?: (pId: string) => Promise<string | null>
  }): Promise<void> {
    const session = await tx.findSession(input.sessionId)

    if (!session) failSession('TABLE_SESSION_NOT_FOUND', 'La cuenta no existe')
    assertActive(session!)
    if (session!.tableId !== input.tableId) failSession('TABLE_SESSION_TABLE_MISMATCH', 'La cuenta pertenece a otra mesa')
    const items = await tx.listItems([session!.sessionId])

    if (!items.some(item => item.status === 'ACTIVE')) failSession('TABLE_SESSION_EMPTY', 'La cuenta no tiene productos para cobrar')
    await assertCurrentPrices(items, input.currentPrice, input.currentExtraPrice, input.currentTaxKey)
  }

  static async settle (tx: SessionTx, input: {
    storeId: string
    sessionId: string
    tableId: string
    expectedVersion: number | null
    saleId: string
    saleReference: string
    saleTotal: string | null
    lines: Array<{ pId: string; quantity: number; extras: Array<{ exPid: string; quantity: number }> }>
    actorId: string | null
    currentPrice: (pId: string) => Promise<string | null>
    currentExtraPrice: (pId: string, exPid: string) => Promise<string | null>
    currentTaxKey?: (pId: string) => Promise<string | null>
  }): Promise<{ session: TableSession; events: SessionEventDraft[] }> {
    const session = await tx.lockSession(input.sessionId)

    assertActive(session)
    if (session.tableId !== input.tableId) failSession('TABLE_SESSION_TABLE_MISMATCH', 'La cuenta pertenece a otra mesa')
    assertVersion(session, input.expectedVersion)
    const items = await tx.listItems([session.sessionId])

    if (!sameConsumption(items, input.lines)) {
      failSession('TABLE_SESSION_LINES_MISMATCH', 'La venta no coincide con los consumos de la mesa. Recarga la cuenta.')
    }
    await assertCurrentPrices(items, input.currentPrice, input.currentExtraPrice, input.currentTaxKey)
    const at = now()
    const actorId = input.actorId ?? 'system'
    const next: TableSession = {
      ...session, status: 'CLOSED', saleId: input.saleId, saleReference: input.saleReference, settledTotal: input.saleTotal,
      closedBy: actorId, closedAt: at, updatedAt: at, version: session.version + 1
    }

    await tx.updateSession(next)
    // Idempotent: the sale already consumed them before decrementing stock (see consume()).
    await tx.consumeSession(next.sessionId)
    // One sale for the whole group: its joined tables are freed with it.
    const links = await tx.listLinks([next.sessionId])

    await tx.closeLinks(next.sessionId, at)
    const draft = (type: TableEventType, payload: Record<string, unknown>, tableId = next.tableId): SessionEventDraft => ({
      eventId: randomUUID(), idStore: input.storeId, sessionId: next.sessionId, tableId, type, actorId,
      version: next.version, requestKey: null, payload, occurredAt: at
    })
    const events = [
      draft('TABLE_PAYMENT_REGISTERED', { saleId: input.saleId, saleReference: input.saleReference, total: input.saleTotal }),
      draft('TABLE_SESSION_CLOSED', { saleId: input.saleId }),
      ...links.map(link => draft('TABLE_UNLINKED', { reason: 'CLOSED', saleId: input.saleId }, link.tableId))
    ]

    for (const event of events) await tx.insertEvent(event)

    return { session: next, events }
  }

  /**
   * First step of charging a tab, inside the SALE transaction and BEFORE stock is
   * decremented: checks the tab and consumes its reservations, so the sale takes
   * the units this tab already committed instead of competing for them.
   */
  static async consume (tx: SessionTx, input: { sessionId: string; tableId: string }): Promise<{ openedAt: string }> {
    const session = await tx.lockSession(input.sessionId)

    assertActive(session)
    if (session.tableId !== input.tableId) failSession('TABLE_SESSION_TABLE_MISMATCH', 'La cuenta pertenece a otra mesa')
    await tx.consumeSession(session.sessionId)

    // When the tab was opened: the license grace for charging it is measured from there.
    return { openedAt: session.openedAt }
  }

  /* ----------------------------- helpers ----------------------------- */

  /** The client of a tab must exist and not be deleted (row lock: a deletion in progress is seen). */
  private async assertClient (tx: SessionTx, clientId: string | null): Promise<void> {
    if (clientId && !(await tx.lockClient(clientId))) failSession('TABLE_SESSION_INVALID_INPUT', 'El cliente no existe o fue eliminado. Elige otro.')
  }

  /** A table joined to another tab cannot get its own tab nor receive a transferred one. */
  private async assertNotLinked (tx: SessionTx, table: FloorTableRow): Promise<void> {
    const link = await tx.findActiveLink(table.tableId)

    if (!link) return
    const host = await tx.findSession(link.sessionId)
    const hostTable = host ? await tx.findTable(host.tableId) : null

    failSession('TABLE_LINKED', `${table.tableName} está unida a ${hostTable?.tableName ?? 'otra mesa'}. Sepárala primero.`)
  }

  /** Tables served by a tab: its own table first, then the joined ones. */
  private async tablesOf (tx: SessionTx, session: TableSession): Promise<GroupTable[]> {
    const links = await tx.listLinks([session.sessionId])
    const ids = [session.tableId, ...links.map(link => link.tableId)]
    const rows = await Promise.all(ids.map(tableId => tx.findTable(tableId)))

    return ids.map((tableId, index) => ({ tableId, tableName: rows[index]?.tableName ?? 'Mesa' }))
  }

  private async setStatus (input: { sessionId: string; expectedVersion?: number | null; requestKey?: string | null }, actor: SessionActor,
    status: 'OPEN' | 'PAYMENT_PENDING', type: TableEventType): Promise<SessionView> {
    const requestKey = requestKeyOf(input.requestKey)

    return this.write(requestKey, async tx => {
      const session = await tx.lockSession(input.sessionId)

      this.assertHandles(session, actor)
      assertActive(session)
      assertVersion(session, input.expectedVersion)
      if (session.status === status) {
        failSession('TABLE_SESSION_INVALID_TRANSITION', status === 'PAYMENT_PENDING' ? 'La cuenta ya fue solicitada' : 'La cuenta ya está abierta')
      }
      const items = await tx.listItems([session.sessionId])

      if (status === 'PAYMENT_PENDING' && sessionTotals(session, items).itemCount === 0) {
        failSession('TABLE_SESSION_EMPTY', 'Agrega productos antes de pedir la cuenta')
      }
      const next = this.bump(session, { status })

      await tx.updateSession(next)

      return { session: next, items, event: this.event(next, type, actor, requestKey, {}) }
    }, { types: [type], sessionId: input.sessionId, actor, content: { status } })
  }

  /**
   * Runs a write: replays an already-applied request (idempotency), commits, then publishes.
   */
  private async write (requestKey: string | null,
    work: (tx: SessionTx) => Promise<{ session: TableSession; items: TableSessionItem[]; event: SessionEventDraft; extra?: SessionEventDraft[] }>,
    expected?: { types: TableEventType[]; sessionId?: string; actor?: SessionActor; content?: unknown }): Promise<SessionView> {
    const contentHash = requestKey && expected?.content !== undefined ? createHash('sha256').update(JSON.stringify(expected.content)).digest('hex') : null
    const run = () => this.repository.transaction(async tx => {
      if (requestKey) {
        const previous = await tx.findEventByRequestKey(requestKey)

        if (previous) {
          // A key reused for ANOTHER operation must never return someone else's result.
          if ((expected && !expected.types.includes(previous.type)) || (expected?.sessionId && previous.sessionId !== expected.sessionId)) {
            failSession('TABLE_SESSION_REQUEST_REUSED', 'La referencia de la operación ya se usó para otra acción')
          }
          // Another user reusing the key must not get a silent success with someone else's result.
          if (expected?.actor && previous.actorId && previous.actorId !== expected.actor.id) {
            failSession('TABLE_SESSION_REQUEST_CONFLICT', 'La solicitud ya fue usada por otro usuario; intenta de nuevo')
          }
          // Same key, other content: answering "done" would silently drop what this request asked for.
          // Events recorded before this check carry no hash and replay as before.
          if (contentHash && previous.payload.contentHash && previous.payload.contentHash !== contentHash) {
            failSession('TABLE_SESSION_REQUEST_REUSED', 'Esta operación ya se registró con otros datos. Actualiza la mesa y revisa la cuenta antes de repetirla.')
          }
          const session = await tx.findSession(previous.sessionId)

          if (!session) failSession('TABLE_SESSION_NOT_FOUND', 'La cuenta de la mesa no existe')
          // The actor's own assignment handed the tab away: it was applied, so the replay succeeds,
          // but without the tab's detail (an OWN actor no longer sees it).
          if (expected?.actor && previous.type === 'TABLE_SESSION_ASSIGNED' && previous.actorId === expected.actor.id &&
            !this.handles(session!, expected.actor)) throw new AssignedAwayReplay()
          // Replaying must not leak a tab that was reassigned away from an OWN actor.
          this.assertHandles(session, expected?.actor)

          return { replay: true as const, session: session!, items: await tx.listItems([previous.sessionId]), event: null, extra: [] }
        }
      }
      const outcome = await work(tx)

      // Every tab this operation changed (joining and moving touch two) was locked by `work`: a charge cannot open in between.
      for (const sessionId of new Set([outcome.event, ...outcome.extra ?? []].map(event => event.sessionId))) {
        if (await tx.isBeingCharged(sessionId)) failSession('TABLE_SESSION_CHARGING', 'Esta cuenta tiene un cobro con QR abierto. Termínalo o elige «Cobrar de otra forma» antes de cambiarla.')
      }
      await tx.insertEvent(contentHash ? { ...outcome.event, payload: { ...outcome.event.payload, contentHash } } : outcome.event)
      // Other tables touched by the same operation (no requestKey: the main event carries it).
      for (const extra of outcome.extra ?? []) await tx.insertEvent(extra)

      return { replay: false as const, ...outcome, extra: outcome.extra ?? [] }
    })
    let result: Awaited<ReturnType<typeof run>>

    try {
      result = await run()
    } catch (error) {
      if (error instanceof InsufficientStockError) {
        const { pId, requested, available, onHand, reserved, unitType, name } = error.payload

        throw new TableSessionError('TABLE_STOCK_UNAVAILABLE', error.message, { unitType: unitType ?? 'PRODUCT', unitId: pId, name: name ?? null, requested, available, onHand: onHand ?? null, reserved: reserved ?? null })
      }
      if (error instanceof InventoryLotError) throw new TableSessionError('TABLE_STOCK_UNAVAILABLE', error.message)
      if (error instanceof TableSessionError || !isUniqueViolation(error)) throw error
      // A concurrent twin committed first: the same request is replayed; otherwise the
      // one-active-session-per-table index rejected a second opening/transfer.
      if (requestKey) result = await run()
      else throw new TableSessionError('TABLE_ALREADY_OPEN', 'La mesa ya tiene una cuenta abierta')
    }
    // Only reached after commit. A replay publishes nothing new.
    if (!result.replay && result.event) this.activity.publish(toActivity(result.event))
    if (!result.replay) for (const extra of result.extra) this.activity.publish(toActivity(extra))

    return this.view(result.session, result.items)
  }

  private bump (session: TableSession, changes: Partial<TableSession>): TableSession {
    return { ...session, ...changes, version: session.version + 1, updatedAt: now() }
  }

  private event (session: TableSession, type: TableEventType, actor: SessionActor, requestKey: string | null,
    payload: Record<string, unknown>): SessionEventDraft {
    return {
      eventId: randomUUID(), idStore: this.storeId, sessionId: session.sessionId, tableId: session.tableId, type,
      actorId: actor.id, version: session.version, requestKey, payload, occurredAt: now()
    }
  }

  /** OWN scope only reaches the tabs assigned to the actor; internal callers (no actor/scope) are unrestricted. */
  private handles (session: TableSession, actor?: SessionActor): boolean {
    return actor?.scope !== 'OWN' || handlesTab(session, actor.id)
  }

  /** A missing tab is reported by assertActive (NOT_FOUND), never as forbidden. */
  private assertHandles (session: TableSession | null, actor?: SessionActor): void {
    if (session && !this.handles(session, actor)) failSession('TABLE_SESSION_FORBIDDEN', 'Esta cuenta la atiende otro empleado')
  }

  private view (session: TableSession, items: readonly TableSessionItem[]): SessionView {
    const own = items.filter(item => item.sessionId === session.sessionId)

    return { session, items: own, totals: sessionTotals(session, own) }
  }
}

export type SessionEventDraft = Parameters<SessionTx['insertEvent']>[0]

export const toActivity = (event: SessionEventDraft): TableActivityEvent => ({
  eventId: event.eventId,
  eventType: event.type,
  storeId: event.idStore,
  tableId: event.tableId,
  sessionId: event.sessionId,
  saleId: typeof event.payload.saleId === 'string' ? event.payload.saleId : null,
  version: event.version,
  occurredAt: event.occurredAt,
  actorId: event.actorId
})

export { isActiveSession, TableSessionError }

/** Tables of a tab's group from already loaded links and names (floor view). */
function groupTablesOf (session: TableSession, links: readonly TableLink[], names: ReadonlyMap<string, string>): GroupTable[] {
  const ids = [session.tableId, ...links.filter(link => link.sessionId === session.sessionId).map(link => link.tableId)]

  return ids.map(tableId => ({ tableId, tableName: names.get(tableId) ?? 'Mesa' }))
}
