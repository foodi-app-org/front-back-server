import { NON_PERSON_IDS } from '@shared/infrastructure/authorization/visibility-scope'
import { readFloorLayout } from '../../domain/floor-layout'
import { scheduleInventoryFlush } from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'
import type { CashRepository, TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'

import { InventoryLedger } from '@modules/stock/infrastructure/reservations/inventory-ledger'

import type { FloorTableRow, SessionEventRecord, SessionRepository, SessionTx, TableLink } from '../../application/table-sessions.ports'
import type { SessionExtra, TableSession, TableSessionItem, TableSessionStatus } from '../../domain/table-session'

type Row = Record<string, unknown>

const iso = (value: unknown): string => (value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString())
const isoOrNull = (value: unknown): string | null => (value == null ? null : iso(value))
const textOrNull = (value: unknown): string | null => (value == null ? null : String(value))
const json = <T>(value: unknown, fallback: T): T => {
  if (value == null) return fallback
  if (typeof value !== 'string') return value as T
  try { return JSON.parse(value) as T } catch { return fallback }
}

const toSession = (row: Row): TableSession => ({
  sessionId: String(row.sessionId),
  idStore: String(row.idStore),
  tableId: String(row.tableId),
  status: String(row.status) as TableSessionStatus,
  guests: row.guests == null ? null : Number(row.guests),
  clientId: textOrNull(row.clientId),
  note: textOrNull(row.note),
  version: Number(row.version),
  nextOrderNumber: Number(row.nextOrderNumber),
  saleId: textOrNull(row.saleId),
  saleReference: textOrNull(row.saleReference),
  settledTotal: textOrNull(row.settledTotal),
  cancelReason: textOrNull(row.cancelReason),
  openedBy: String(row.openedBy),
  assignedTo: textOrNull(row.assignedTo),
  openedAt: iso(row.openedAt),
  updatedAt: iso(row.updatedAt),
  closedBy: textOrNull(row.closedBy),
  closedAt: isoOrNull(row.closedAt),
  mergedIntoSessionId: textOrNull(row.mergedIntoSessionId)
})

const toLink = (row: Row): TableLink => ({
  linkId: String(row.linkId),
  sessionId: String(row.sessionId),
  tableId: String(row.tableId),
  linkedBy: String(row.linkedBy),
  linkedAt: iso(row.linkedAt)
})

/** `IN (:a0,:a1…)` placeholders for a list, written into `params`. */
const inList = (values: readonly string[], params: Record<string, unknown>, key: string): string =>
  values.map((value, index) => { params[`${key}${index}`] = value; return `:${key}${index}` }).join(',')

const toItem = (row: Row): TableSessionItem => ({
  itemId: String(row.itemId),
  sessionId: String(row.sessionId),
  orderNumber: Number(row.orderNumber),
  pId: String(row.pId),
  productName: String(row.productName),
  quantity: Number(row.quantity),
  // BIGINT: Postgres returns strings, SQLite numbers. Always handled as exact strings.
  unitPriceMinor: String(row.unitPriceMinor),
  lineTotalMinor: String(row.lineTotalMinor),
  extras: json<SessionExtra[]>(row.extras, []),
  optionals: json<unknown[]>(row.optionals, []),
  comment: textOrNull(row.comment),
  status: String(row.status) === 'VOID' ? 'VOID' : 'ACTIVE',
  addedBy: String(row.addedBy),
  addedAt: iso(row.addedAt),
  voidedBy: textOrNull(row.voidedBy),
  voidedAt: isoOrNull(row.voidedAt),
  voidReason: textOrNull(row.voidReason),
  taxKey: textOrNull(row.taxKey)
})

const toTable = (row: Row): FloorTableRow => ({
  tableId: String(row.tableId),
  tableName: String(row.tableName),
  seats: row.seats == null ? null : Number(row.seats),
  section: textOrNull(row.section),
  tableState: Number(row.tableState),
  layout: readFloorLayout(row.floorLayout)
})

const ACTIVE = `('OPEN','PAYMENT_PENDING')`

/** Qualified links tables known to exist (only a positive answer is cached: a later migration may still create it). */
const linksTables = new Set<string>()

/**
 * Whether the "unificar mesas" links table exists. A tenant whose migration failed still serves the
 * floor (no links) instead of failing every query; checked through the catalog, because a failed
 * query would abort the whole transaction on Postgres. `qualified` is the quoted name from `table()`.
 */
export async function linksTableExists (query: (sql: string, params: Record<string, unknown>) => Promise<Array<{ n?: unknown }>>, qualified: string): Promise<boolean> {
  if (linksTables.has(qualified)) return true
  const pg = /^"([^"]+)"\."([^"]+)"$/.exec(qualified)
  const rows = pg
    ? await query(`SELECT COUNT(*) AS "n" FROM information_schema.tables WHERE table_schema=:schema AND table_name=:name`, { schema: pg[1], name: pg[2] })
    : await query(`SELECT COUNT(*) AS "n" FROM sqlite_master WHERE type='table' AND name=:name`, { name: qualified.replace(/^"|"$/g, '') })
  const exists = Number(rows[0]?.n ?? 0) > 0
  if (exists) linksTables.add(qualified)

  return exists
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Table sessions on the tenant schema through the cash TransactionPort (dialect-aware, one transaction per write). */
export class PortSessionTx implements SessionTx {
  private readonly inventory: InventoryLedger

  constructor (private readonly tx: TransactionPort, private readonly storeId: string) {
    this.inventory = new InventoryLedger(tx, storeId)
  }

  private async recipeLines<T extends { pId: string, quantity: number, extras: ReadonlyArray<{ exPid: string, quantity: number }> }> (lines: readonly T[]): Promise<T[]> {
    if (!this.tx.transaction) return [...lines]
    // Carga diferida: los puertos simulados de las pruebas no necesitan modelos Sequelize.
    const { SequelizeRecipeRepository } = require('@modules/recipes/infrastructure/recipe.repository') as typeof import('@modules/recipes/infrastructure/recipe.repository')
    const recipes = new SequelizeRecipeRepository(this.storeId)
    const transaction = this.tx.transaction as import('sequelize').Transaction
    await recipes.ingredientsOf(lines.map(line => line.pId), transaction)
    const expanded: T[] = []
    for (const line of lines) {
      const ingredients = await recipes.explode(line.pId, line.quantity, transaction)
      if (!ingredients) { expanded.push(line); continue }
      for (const [index, ingredient] of ingredients.entries()) {
        expanded.push({ ...line, pId: ingredient.ingredientId, quantity: ingredient.qty, extras: index === 0 ? line.extras : [] })
      }
    }
    return expanded
  }

  async lockUnits (lines: Parameters<SessionTx['lockUnits']>[0]) {
    const expanded = await this.recipeLines(lines)
    await this.inventory.lockLines([...lines, ...expanded])
  }
  async reserveItems (input: Parameters<SessionTx['reserveItems']>[0]) {
    await this.inventory.reserve({ ...input, lines: await this.recipeLines(input.items) })
  }
  async releaseItems (itemIds: readonly string[]) { await this.inventory.releaseItems(itemIds) }
  async releaseSession (sessionId: string) { await this.inventory.releaseSession(sessionId) }
  async moveSession (sessionId: string, tableId: string) { await this.inventory.moveSession(sessionId, tableId) }
  async moveReservations (itemIds: readonly string[], fromSessionId: string, toSessionId: string, toTableId: string) { await this.inventory.moveItems(itemIds, fromSessionId, toSessionId, toTableId) }
  async consumeSession (sessionId: string) { await this.inventory.consumeSession(sessionId) }
  async touchSession (sessionId: string) { await this.inventory.touchSession(sessionId) }

  private get sessions () { return this.tx.table('table_sessions') }
  private get items () { return this.tx.table('table_session_items') }
  private get events () { return this.tx.table('table_session_events') }
  private get links () { return this.tx.table('table_session_tables') }
  private hasLinks () { return linksTableExists((sql, params) => this.tx.query(sql, params), this.links) }

  async lockTable (tableId: string) {
    if (!UUID.test(tableId)) return
    // No-op write = row lock on Postgres (SQLite IMMEDIATE transactions already serialize writers).
    await this.tx.exec(`UPDATE ${this.tx.table('store_tables')} SET "tableState"="tableState" WHERE "tableId"=:tableId`, { tableId })
  }

  async findTable (tableId: string) {
    // store_tables.tableId is a UUID: a malformed id must not reach Postgres (it aborts the transaction).
    if (!UUID.test(tableId)) return null
    const [row] = await this.tx.query<Row>(
      `SELECT "tableId","tableName","seats","section","tableState","floorLayout" FROM ${this.tx.table('store_tables')} WHERE "tableId"=:tableId`, { tableId })

    return row ? toTable(row) : null
  }

  async listTables () {
    const rows = await this.tx.query<Row>(
      `SELECT "tableId","tableName","seats","section","tableState","floorLayout" FROM ${this.tx.table('store_tables')} ORDER BY "section","tableName"`)

    return rows.map(toTable)
  }

  async lockSession (sessionId: string) {
    // Row lock on Postgres (SQLite IMMEDIATE transactions already serialize writers).
    await this.tx.exec(`UPDATE ${this.sessions} SET "version"="version" WHERE "sessionId"=:sessionId AND "idStore"=:store`,
      { sessionId, store: this.storeId })

    return this.findSession(sessionId)
  }

  async findSession (sessionId: string) {
    const [row] = await this.tx.query<Row>(`SELECT * FROM ${this.sessions} WHERE "sessionId"=:sessionId AND "idStore"=:store`,
      { sessionId, store: this.storeId })

    return row ? toSession(row) : null
  }

  async findActiveByTable (tableId: string) {
    const [row] = await this.tx.query<Row>(
      `SELECT * FROM ${this.sessions} WHERE "tableId"=:tableId AND "idStore"=:store AND "status" IN ${ACTIVE}`, { tableId, store: this.storeId })

    return row ? toSession(row) : null
  }

  async listActiveSessions () {
    return (await this.tx.query<Row>(`SELECT * FROM ${this.sessions} WHERE "idStore"=:store AND "status" IN ${ACTIVE}`,
      { store: this.storeId })).map(toSession)
  }

  async listHistory (tableId: string | null, limit: number, handler?: string | null) {
    // Same rule as handlesTab: a blank or placeholder assignedTo (isPersonId) falls back to openedBy.
    const handled = `CASE WHEN TRIM(COALESCE("assignedTo",'')) <> '' AND LOWER(TRIM("assignedTo")) NOT IN (:nonPerson)
      THEN TRIM("assignedTo") ELSE TRIM("openedBy") END = :handler`
    const rows = await this.tx.query<Row>(
      `SELECT * FROM ${this.sessions} WHERE "idStore"=:store AND "status" NOT IN ${ACTIVE} ${tableId ? 'AND "tableId"=:tableId' : ''}
        ${handler ? `AND ${handled}` : ''}
        ORDER BY "openedAt" DESC LIMIT ${Math.trunc(limit)}`,
      { store: this.storeId, ...(tableId ? { tableId } : {}), ...(handler ? { handler: handler.trim(), nonPerson: [...NON_PERSON_IDS] } : {}) })

    return rows.map(toSession)
  }

  async insertSession (session: TableSession) {
    await this.tx.exec(`INSERT INTO ${this.sessions}
      ("sessionId","idStore","tableId","status","guests","clientId","note","version","nextOrderNumber","saleId","saleReference",
       "settledTotal","cancelReason","openedBy","assignedTo","openedAt","updatedAt","closedBy","closedAt")
      VALUES (:sessionId,:idStore,:tableId,:status,:guests,:clientId,:note,:version,:nextOrderNumber,:saleId,:saleReference,
       :settledTotal,:cancelReason,:openedBy,:assignedTo,:openedAt,:updatedAt,:closedBy,:closedAt)`, { ...session })
  }

  async updateSession (session: TableSession) {
    await this.tx.exec(`UPDATE ${this.sessions} SET "tableId"=:tableId,"status"=:status,"guests"=:guests,"clientId"=:clientId,
      "note"=:note,"version"=:version,"nextOrderNumber"=:nextOrderNumber,"saleId"=:saleId,"saleReference"=:saleReference,
      "settledTotal"=:settledTotal,"cancelReason"=:cancelReason,"assignedTo"=:assignedTo,"updatedAt"=:updatedAt,"closedBy"=:closedBy,"closedAt"=:closedAt,
      "mergedIntoSessionId"=:mergedIntoSessionId
      WHERE "sessionId"=:sessionId AND "idStore"=:idStore`, { ...session, mergedIntoSessionId: session.mergedIntoSessionId ?? null })
  }

  async findActiveLink (tableId: string) {
    if (!(await this.hasLinks())) return null
    const [row] = await this.tx.query<Row>(`SELECT * FROM ${this.links} WHERE "tableId"=:tableId AND "idStore"=:store AND "unlinkedAt" IS NULL`,
      { tableId, store: this.storeId })

    return row ? toLink(row) : null
  }

  async listLinks (sessionIds: readonly string[]) {
    if (sessionIds.length === 0 || !(await this.hasLinks())) return []
    const params: Record<string, unknown> = { store: this.storeId }
    const rows = await this.tx.query<Row>(`SELECT * FROM ${this.links} WHERE "idStore"=:store AND "unlinkedAt" IS NULL
      AND "sessionId" IN (${inList(sessionIds, params, 's')}) ORDER BY "linkedAt","tableId"`, params)

    return rows.map(toLink)
  }

  linksAvailable () { return this.hasLinks() }

  async insertLink (link: TableLink) {
    await this.tx.exec(`INSERT INTO ${this.links} ("linkId","idStore","sessionId","tableId","linkedBy","linkedAt","unlinkedAt")
      VALUES (:linkId,:idStore,:sessionId,:tableId,:linkedBy,:linkedAt,NULL)`, { ...link, idStore: this.storeId })
  }

  async closeLinks (sessionId: string, at: string, tableId?: string) {
    if (!(await this.hasLinks())) return
    await this.tx.exec(`UPDATE ${this.links} SET "unlinkedAt"=:at WHERE "idStore"=:store AND "sessionId"=:sessionId AND "unlinkedAt" IS NULL
      ${tableId ? 'AND "tableId"=:tableId' : ''}`, { at, store: this.storeId, sessionId, ...(tableId ? { tableId } : {}) })
  }

  async moveLinks (fromSessionId: string, toSessionId: string) {
    if (!(await this.hasLinks())) return
    await this.tx.exec(`UPDATE ${this.links} SET "sessionId"=:toSessionId WHERE "idStore"=:store AND "sessionId"=:fromSessionId AND "unlinkedAt" IS NULL`,
      { store: this.storeId, fromSessionId, toSessionId })
  }

  async moveItems (itemIds: readonly string[], fromSessionId: string, toSessionId: string, orderMap: ReadonlyMap<number, number>) {
    if (itemIds.length === 0) return
    // One statement per source order: lines of the same order keep travelling together.
    for (const [from, to] of orderMap) {
      const params: Record<string, unknown> = { store: this.storeId, fromSessionId, toSessionId, from, to }
      await this.tx.exec(`UPDATE ${this.items} SET "sessionId"=:toSessionId,"orderNumber"=:to
        WHERE "idStore"=:store AND "sessionId"=:fromSessionId AND "orderNumber"=:from AND "itemId" IN (${inList(itemIds, params, 'i')})`, params)
    }
  }

  async listItems (sessionIds: readonly string[]) {
    if (sessionIds.length === 0) return []
    const params: Record<string, unknown> = { store: this.storeId }
    const placeholders = sessionIds.map((id, index) => { params[`s${index}`] = id; return `:s${index}` }).join(',')
    const rows = await this.tx.query<Row>(`SELECT * FROM ${this.items} WHERE "idStore"=:store AND "sessionId" IN (${placeholders})
      ORDER BY "orderNumber","addedAt","itemId"`, params)

    return rows.map(toItem)
  }

  async insertItems (items: readonly TableSessionItem[]) {
    for (const item of items) {
      await this.tx.exec(`INSERT INTO ${this.items}
        ("itemId","sessionId","idStore","orderNumber","pId","productName","quantity","unitPriceMinor","lineTotalMinor","extras",
         "optionals","comment","status","addedBy","addedAt","voidedBy","voidedAt","voidReason","taxKey")
        VALUES (:itemId,:sessionId,:idStore,:orderNumber,:pId,:productName,:quantity,:unitPriceMinor,:lineTotalMinor,:extras,
         :optionals,:comment,:status,:addedBy,:addedAt,:voidedBy,:voidedAt,:voidReason,:taxKey)`, {
        ...item, taxKey: item.taxKey ?? null, idStore: this.storeId, extras: JSON.stringify(item.extras), optionals: JSON.stringify(item.optionals)
      })
    }
  }

  async voidItem (itemId: string, sessionId: string, by: string, at: string, reason: string) {
    await this.tx.exec(`UPDATE ${this.items} SET "status"='VOID',"voidedBy"=:by,"voidedAt"=:at,"voidReason"=:reason
      WHERE "itemId"=:itemId AND "sessionId"=:sessionId AND "idStore"=:store AND "status"='ACTIVE'`,
    { itemId, sessionId, by, at, reason, store: this.storeId })
  }

  async updateItemPrice (itemId: string, sessionId: string, unitPriceMinor: string, lineTotalMinor: string, extras: SessionExtra[], taxKey?: string | null) {
    // Repricing also adopts the current fiscal category (TBL-2); unknown (null) keeps the stored one.
    await this.tx.exec(`UPDATE ${this.items} SET "unitPriceMinor"=:unitPriceMinor,"lineTotalMinor"=:lineTotalMinor,"extras"=:extras,
      "taxKey"=COALESCE(:taxKey,"taxKey")
      WHERE "itemId"=:itemId AND "sessionId"=:sessionId AND "idStore"=:store AND "status"='ACTIVE'`,
    { itemId, sessionId, unitPriceMinor, lineTotalMinor, extras: JSON.stringify(extras), taxKey: taxKey ?? null, store: this.storeId })
  }

  async findEventByRequestKey (requestKey: string) {
    const [row] = await this.tx.query<Row>(`SELECT * FROM ${this.events} WHERE "requestKey"=:requestKey AND "idStore"=:store`,
      { requestKey, store: this.storeId })

    return row
      ? { ...(row as unknown as SessionEventRecord), version: Number(row.version), payload: json(row.payload, {}), occurredAt: iso(row.occurredAt) }
      : null
  }

  async insertEvent (event: SessionEventRecord) {
    await this.tx.exec(`INSERT INTO ${this.events}
      ("eventId","idStore","sessionId","tableId","type","actorId","version","requestKey","payload","occurredAt")
      VALUES (:eventId,:idStore,:sessionId,:tableId,:type,:actorId,:version,:requestKey,:payload,:occurredAt)`,
    { ...event, payload: JSON.stringify(event.payload) })
  }
}

export class SequelizeTableSessionRepository implements SessionRepository {
  private readonly cash: CashRepository

  constructor (private readonly storeId: string, cash?: CashRepository) {
    this.cash = cash ?? new SequelizeCashRepository(storeId)
  }

  async transaction<T> (work: (tx: SessionTx) => Promise<T>): Promise<T> {
    const result = await this.cash.transaction(port => work(new PortSessionTx(port, this.storeId)))
    // Committed: publish inventory availability written to the outbox by this transaction.
    scheduleInventoryFlush(this.storeId)

    return result
  }

  read<T> (work: (tx: SessionTx) => Promise<T>): Promise<T> {
    const run = (port: TransactionPort) => work(new PortSessionTx(port, this.storeId))

    return this.cash.read ? this.cash.read(run) : this.cash.transaction(run)
  }

  /** The session port inside an existing (sale) transaction. */
  bind (transaction: unknown): SessionTx {
    return new PortSessionTx(this.cash.bind(transaction), this.storeId)
  }
}
