import { randomUUID } from 'node:crypto'

import {
  assertActive, assertVersion, deriveTableStatus, failSession, isActiveSession, lineTotalMinor, optionalText, positiveInt,
  sameConsumption, sessionTotals, type TableEventType, type TableOperationalStatus, type TableSession, type TableSessionItem,
  TableSessionError
} from '../domain/table-session'
import { InsufficientStockError } from '@modules/stock/domain/errors/errors'

import { tableTicket, type TableTicketKind } from '../domain/table-ticket'
import type {
  FloorTableRow, SessionActor, SessionCatalog, SessionRepository, SessionTx, TableActivityEvent, TableActivityPublisher
} from './table-sessions.ports'

export interface SessionView {
  session: TableSession
  items: TableSessionItem[]
  totals: ReturnType<typeof sessionTotals>
}

export interface FloorEntry {
  table: FloorTableRow
  status: TableOperationalStatus
  session: SessionView | null
}

export interface NewItemInput {
  pId: string
  quantity: number
  extras?: Array<{ exPid: string; quantity: number }> | null
  optionals?: unknown[] | null
  comment?: string | null
}

const MAX_ITEMS_PER_ORDER = 100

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
export class TableSessionService {
  constructor (
    private readonly storeId: string,
    private readonly repository: SessionRepository,
    private readonly catalog: SessionCatalog,
    private readonly activity: TableActivityPublisher
  ) {}

  /* ------------------------------ reads ------------------------------ */

  async floor (): Promise<FloorEntry[]> {
    return this.repository.read(async tx => {
      const [tables, sessions] = await Promise.all([tx.listTables(), tx.listActiveSessions()])
      const items = await tx.listItems(sessions.map(session => session.sessionId))
      const byTable = new Map(sessions.map(session => [session.tableId, session]))

      return tables.map(table => {
        const session = byTable.get(table.tableId) ?? null

        return {
          table,
          status: deriveTableStatus(table.tableState, session),
          session: session ? this.view(session, items) : null
        }
      })
    })
  }

  async get (sessionId: string): Promise<SessionView | null> {
    return this.repository.read(async tx => {
      const session = await tx.findSession(sessionId)
      if (!session) return null

      return this.view(session, await tx.listItems([session.sessionId]))
    })
  }

  async history (tableId: string | null, limit = 20): Promise<SessionView[]> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit) || 20, 1), 100)

    return this.repository.read(async tx => {
      const sessions = await tx.listHistory(tableId, safeLimit)
      const items = await tx.listItems(sessions.map(session => session.sessionId))

      return sessions.map(session => this.view(session, items))
    })
  }

  /** Pre-bill ("precuenta") or kitchen order ("comanda") of an ACTIVE tab, ready for the receipt printer. */
  async ticket (sessionId: string, kind: TableTicketKind, orderNumber?: number | null) {
    return this.repository.read(async tx => {
      const session = await tx.findSession(sessionId)
      assertActive(session)
      const [table, items] = await Promise.all([tx.findTable(session.tableId), tx.listItems([session.sessionId])])

      return tableTicket({ kind, tableName: table?.tableName ?? 'Mesa', section: table?.section ?? null, session, items, orderNumber })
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
      const table = await tx.findTable(input.tableId)
      if (!table) failSession('TABLE_NOT_FOUND', 'La mesa no existe')
      if (Number(table!.tableState) === 0) failSession('TABLE_INACTIVE', 'La mesa está desactivada')
      if (await tx.findActiveByTable(table!.tableId)) failSession('TABLE_ALREADY_OPEN', 'La mesa ya tiene una cuenta abierta')

      const at = now()
      const session: TableSession = {
        sessionId: randomUUID(), idStore: this.storeId, tableId: table!.tableId, status: 'OPEN',
        guests, clientId, note, version: 1, nextOrderNumber: 1, saleId: null, saleReference: null, settledTotal: null,
        cancelReason: null, openedBy: actor.id, openedAt: at, updatedAt: at, closedBy: null, closedAt: null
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
    }, { types: ['TABLE_SESSION_OPENED'] })
  }

  async addItems (input: { sessionId: string; expectedVersion?: number | null; items: NewItemInput[]; requestKey?: string | null },
    actor: SessionActor): Promise<SessionView> {
    const requestKey = requestKeyOf(input.requestKey)
    if (!Array.isArray(input.items) || input.items.length === 0) failSession('TABLE_SESSION_INVALID_INPUT', 'Agrega al menos un producto')
    if (input.items.length > MAX_ITEMS_PER_ORDER) failSession('TABLE_SESSION_INVALID_INPUT', `Máximo ${MAX_ITEMS_PER_ORDER} líneas por pedido`)

    // Catalog prices are read first and snapshotted; the sale re-validates them when the tab is settled.
    const priced: Array<{
      product: { pId: string; name: string; unitPriceMinor: string }
      quantity: number
      extras: Awaited<ReturnType<SessionCatalog['extras']>>
      optionals: unknown[]
      comment: string | null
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
      priced.push({ product: product!, quantity, extras, optionals, comment: optionalText(raw.comment, 'Observación') })
    }

    return this.write(requestKey, async tx => {
      // Lock order shared with the sale: inventory units first, then the tab.
      await tx.lockUnits(priced.map(line => ({ pId: line.product.pId, quantity: line.quantity, extras: line.extras })))
      const session = await tx.lockSession(input.sessionId)
      assertActive(session)
      assertVersion(session, input.expectedVersion)
      const at = now()
      const orderNumber = session.nextOrderNumber
      const items: TableSessionItem[] = priced.map(line => ({
        itemId: randomUUID(), sessionId: session.sessionId, orderNumber, pId: line.product.pId, productName: line.product.name,
        quantity: line.quantity, unitPriceMinor: line.product.unitPriceMinor,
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
        items: items.map(item => ({ itemId: item.itemId, pId: item.pId, quantity: item.quantity, extras: item.extras.map(extra => ({ exPid: extra.exPid, quantity: extra.quantity })) }))
      })
      // Adding to a tab whose bill was requested reopens it: the bill is no longer accurate.
      const next = this.bump(session, { nextOrderNumber: orderNumber + 1, status: 'OPEN' })
      await tx.updateSession(next)

      return { session: next, items: await tx.listItems([next.sessionId]), event: this.event(next, 'TABLE_ORDER_ADDED', actor, requestKey, { orderNumber, lines: items.length }) }
    }, { types: ['TABLE_ORDER_ADDED'], sessionId: input.sessionId })
  }

  async voidItem (input: { sessionId: string; expectedVersion?: number | null; itemId: string; reason: string; requestKey?: string | null },
    actor: SessionActor): Promise<SessionView> {
    const requestKey = requestKeyOf(input.requestKey)
    const reason = optionalText(input.reason, 'Motivo')
    if (!reason) failSession('TABLE_SESSION_REASON_REQUIRED', 'Indica el motivo de la anulación')

    return this.write(requestKey, async tx => {
      const session = await tx.lockSession(input.sessionId)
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
    }, { types: ['TABLE_SESSION_UPDATED'], sessionId: input.sessionId })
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
      assertActive(session)
      assertVersion(session, input.expectedVersion)
      const next = this.bump(session, changes)
      await tx.updateSession(next)

      return { session: next, items: await tx.listItems([next.sessionId]), event: this.event(next, 'TABLE_SESSION_UPDATED', actor, requestKey, { fields: Object.keys(changes) }) }
    }, { types: ['TABLE_SESSION_UPDATED'], sessionId: input.sessionId })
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
      const session = await tx.lockSession(input.sessionId)
      assertActive(session)
      assertVersion(session, input.expectedVersion)
      if (session.tableId === input.toTableId) failSession('TABLE_SESSION_INVALID_INPUT', 'Elige una mesa distinta')
      const target = await tx.findTable(input.toTableId)
      if (!target) failSession('TABLE_NOT_FOUND', 'La mesa destino no existe')
      if (Number(target!.tableState) === 0) failSession('TABLE_INACTIVE', 'La mesa destino está desactivada')
      if (await tx.findActiveByTable(target!.tableId)) failSession('TABLE_ALREADY_OPEN', 'La mesa destino ya tiene una cuenta abierta')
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
    }, { types: ['TABLE_SESSION_TRANSFERRED'], sessionId: input.sessionId })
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
    const repriced = new Map<string, { unitPriceMinor: string; extras: TableSessionItem['extras'] }>()
    for (const item of current!.items.filter(candidate => candidate.status === 'ACTIVE')) {
      const product = await this.catalog.product(item.pId)
      if (!product) failSession('TABLE_PRODUCT_UNAVAILABLE', `${item.productName} ya no está disponible: anúlalo de la cuenta`)
      const extras = await this.catalog.extras(item.pId, item.extras.map(extra => ({ exPid: extra.exPid, quantity: extra.quantity })))
      repriced.set(item.itemId, { unitPriceMinor: product!.unitPriceMinor, extras })
    }

    return this.write(requestKey, async tx => {
      const session = await tx.lockSession(input.sessionId)
      assertActive(session)
      assertVersion(session, input.expectedVersion)
      const items = await tx.listItems([session.sessionId])
      const before = sessionTotals(session, items).consumedMinor
      for (const item of items.filter(candidate => candidate.status === 'ACTIVE')) {
        const price = repriced.get(item.itemId)
        // Added by someone else after the prices were read: the version check already failed.
        if (!price) failSession('TABLE_SESSION_VERSION_CONFLICT', 'La cuenta cambió. Vuelve a intentarlo.')
        await tx.updateItemPrice(item.itemId, session.sessionId, price!.unitPriceMinor,
          lineTotalMinor(BigInt(price!.unitPriceMinor), item.quantity, price!.extras).toString(), price!.extras)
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
    }, { types: ['TABLE_SESSION_UPDATED'], sessionId: input.sessionId })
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

      return { session: next, items, event: this.event(next, 'TABLE_SESSION_CANCELLED', actor, requestKey, { reason, pendingMinor: totals.pendingMinor.toString() }) }
    }, { types: ['TABLE_SESSION_CANCELLED'], sessionId: input.sessionId })
  }

  /**
   * Settles the tab inside the SALE transaction (called by RegisterSaleUseCase through
   * its port): locks the session, checks table, state, version, that the sale lines are
   * exactly the tab's consumption and that catalog prices did not change, then closes it.
   */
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
  }): Promise<{ session: TableSession; events: SessionEventDraft[] }> {
    const session = await tx.lockSession(input.sessionId)
    assertActive(session)
    if (session.tableId !== input.tableId) failSession('TABLE_SESSION_TABLE_MISMATCH', 'La cuenta pertenece a otra mesa')
    assertVersion(session, input.expectedVersion)
    const items = await tx.listItems([session.sessionId])
    if (!sameConsumption(items, input.lines)) {
      failSession('TABLE_SESSION_LINES_MISMATCH', 'La venta no coincide con los consumos de la mesa. Recarga la cuenta.')
    }
    for (const item of items.filter(candidate => candidate.status === 'ACTIVE')) {
      const price = await input.currentPrice(item.pId)
      if (price !== item.unitPriceMinor) {
        failSession('TABLE_SESSION_PRICES_CHANGED', `El precio de ${item.productName} cambió desde que se agregó. Actualiza los precios de la cuenta antes de cobrar.`)
      }
      for (const extra of item.extras) {
        if (await input.currentExtraPrice(item.pId, extra.exPid) !== extra.unitPriceMinor) {
          failSession('TABLE_SESSION_PRICES_CHANGED', `El precio del extra ${extra.name} cambió desde que se agregó. Actualiza los precios de la cuenta antes de cobrar.`)
        }
      }
    }
    const at = now()
    const actorId = input.actorId ?? 'system'
    const next: TableSession = {
      ...session, status: 'CLOSED', saleId: input.saleId, saleReference: input.saleReference, settledTotal: input.saleTotal,
      closedBy: actorId, closedAt: at, updatedAt: at, version: session.version + 1
    }
    await tx.updateSession(next)
    // Idempotent: the sale already consumed them before decrementing stock (see consume()).
    await tx.consumeSession(next.sessionId)
    const draft = (type: TableEventType, payload: Record<string, unknown>): SessionEventDraft => ({
      eventId: randomUUID(), idStore: input.storeId, sessionId: next.sessionId, tableId: next.tableId, type, actorId,
      version: next.version, requestKey: null, payload, occurredAt: at
    })
    const events = [
      draft('TABLE_PAYMENT_REGISTERED', { saleId: input.saleId, saleReference: input.saleReference, total: input.saleTotal }),
      draft('TABLE_SESSION_CLOSED', { saleId: input.saleId })
    ]
    for (const event of events) await tx.insertEvent(event)

    return { session: next, events }
  }

  /**
   * First step of charging a tab, inside the SALE transaction and BEFORE stock is
   * decremented: checks the tab and consumes its reservations, so the sale takes
   * the units this tab already committed instead of competing for them.
   */
  static async consume (tx: SessionTx, input: { sessionId: string; tableId: string }): Promise<void> {
    const session = await tx.lockSession(input.sessionId)
    assertActive(session)
    if (session.tableId !== input.tableId) failSession('TABLE_SESSION_TABLE_MISMATCH', 'La cuenta pertenece a otra mesa')
    await tx.consumeSession(session.sessionId)
  }

  /* ----------------------------- helpers ----------------------------- */

  private async setStatus (input: { sessionId: string; expectedVersion?: number | null; requestKey?: string | null }, actor: SessionActor,
    status: 'OPEN' | 'PAYMENT_PENDING', type: TableEventType): Promise<SessionView> {
    const requestKey = requestKeyOf(input.requestKey)

    return this.write(requestKey, async tx => {
      const session = await tx.lockSession(input.sessionId)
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
    }, { types: [type], sessionId: input.sessionId })
  }

  /**
   * Runs a write: replays an already-applied request (idempotency), commits, then publishes.
   */
  private async write (requestKey: string | null,
    work: (tx: SessionTx) => Promise<{ session: TableSession; items: TableSessionItem[]; event: SessionEventDraft }>,
    expected?: { types: TableEventType[]; sessionId?: string }): Promise<SessionView> {
    const run = () => this.repository.transaction(async tx => {
      if (requestKey) {
        const previous = await tx.findEventByRequestKey(requestKey)
        if (previous) {
          // A key reused for ANOTHER operation must never return someone else's result.
          if ((expected && !expected.types.includes(previous.type)) || (expected?.sessionId && previous.sessionId !== expected.sessionId)) {
            failSession('TABLE_SESSION_REQUEST_REUSED', 'La referencia de la operación ya se usó para otra acción')
          }
          const session = await tx.findSession(previous.sessionId)
          if (!session) failSession('TABLE_SESSION_NOT_FOUND', 'La cuenta de la mesa no existe')

          return { replay: true as const, session: session!, items: await tx.listItems([previous.sessionId]), event: null }
        }
      }
      const outcome = await work(tx)
      await tx.insertEvent(outcome.event)

      return { replay: false as const, ...outcome }
    })
    let result: Awaited<ReturnType<typeof run>>
    try {
      result = await run()
    } catch (error) {
      if (error instanceof InsufficientStockError) {
        const { pId, requested, available, onHand, reserved, unitType, name } = error.payload
        throw new TableSessionError('TABLE_STOCK_UNAVAILABLE', error.message, { unitType: unitType ?? 'PRODUCT', unitId: pId, name: name ?? null, requested, available, onHand: onHand ?? null, reserved: reserved ?? null })
      }
      if (error instanceof TableSessionError || !isUniqueViolation(error)) throw error
      // A concurrent twin committed first: the same request is replayed; otherwise the
      // one-active-session-per-table index rejected a second opening/transfer.
      if (requestKey) result = await run()
      else throw new TableSessionError('TABLE_ALREADY_OPEN', 'La mesa ya tiene una cuenta abierta')
    }
    // Only reached after commit. A replay publishes nothing new.
    if (!result.replay && result.event) this.activity.publish(toActivity(result.event))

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
