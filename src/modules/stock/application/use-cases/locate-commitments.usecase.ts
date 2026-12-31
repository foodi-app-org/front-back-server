import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { pendingOrderProducts } from '@modules/pending_sales/domain/pending-sale'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { ConsoleLogger } from '@shared/infrastructure/logger/console.logger'

import {
  type CommitmentEntry, type CommitmentRow, type CommitmentViewer, locateCommitments
} from '../../domain/commitment-locator'
import type { InventoryUnitType } from '../../domain/inventory-reservation'

type Reader = <T>(work: (tx: TransactionPort) => Promise<T>) => Promise<T>
type Row = Record<string, unknown>

export interface CommitmentHandler { userId: string; name: string | null }

export interface CommitmentLocatorView {
  unitType: InventoryUnitType
  unitId: string
  /** Physical units, all ACTIVE committed units and `onHand − reserved` (NOT clamped: < 0 is an inconsistency). */
  onHand: number
  reserved: number
  available: number
  /** Units set aside from sale in a lot (damage, expiry). */
  held: number
  collecting: number
  managed: boolean
  /** Committed units exceed physical stock (INCONSISTENT_RESERVED_STOCK): administrative review. */
  inconsistent: boolean
  totalOutstanding: number
  deniedOutstanding: number
  viewerIsSuperAdmin: boolean
  /** ALL scope on tabs AND waitlist (owner or read_all on both). */
  viewerHasFullAccess: boolean
  entries: Array<Omit<CommitmentEntry, 'detail'> & {
    detail: (Omit<NonNullable<CommitmentEntry['detail']>, 'handlerIds'> & { handlers: CommitmentHandler[] }) | null
  }>
}

export class CommitmentLocatorError extends Error {
  constructor (readonly code: 'INVALID_UNIT', message: string) {
    super(message)
    this.name = 'CommitmentLocatorError'
  }
}

const UNIT_ID = /^[a-zA-Z0-9_-]{1,64}$/
/** public.users.id is STRING(36); anything else cannot match and is not queried. */
const USER_ID = /^[a-zA-Z0-9_-]{1,36}$/
const text = (value: unknown): string | null => value === null || value === undefined ? null : String(value)
const iso = (value: unknown): string => value instanceof Date ? value.toISOString() : String(value ?? '')
const optionalTimestamp = (value: unknown): string | null => {
  if (value == null) return null
  const date = value instanceof Date ? value : new Date(String(value))

  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}
const isManaged = (value: unknown): boolean => value === null || value === undefined ? true : value === true || Number(value) === 1
const logger = new ConsoleLogger()
/**
 * Display names of handlers (public users). Only the name: emails of colleagues are never sent.
 * Failure to resolve names never hides the location.
 */
const handlerNames = async (ids: string[]): Promise<Map<string, string | null>> => {
  const valid = ids.filter(id => USER_ID.test(id))

  if (valid.length === 0) return new Map()
  try {
    const users = await models.User.schema('public').findAll({ attributes: ['id', 'name'], where: { id: valid }, raw: true }) as unknown as Array<{ id: string; name: string | null }>

    return new Map(users.map(user => [String(user.id), typeof user.name === 'string' && user.name.trim() !== '' ? user.name.trim() : null]))
  } catch (error) {
    logger.warn(`LocateCommitments: handler names unavailable (${error instanceof Error ? error.name : 'unknown error'})`)

    return new Map()
  }
}

/**
 * ACTIVE reservations (outstanding > 0) of one unit joined with their origin (tab / waitlist order),
 * in the caller's transaction. Shared by the locator (read) and the anomaly release (write, unit locked).
 */
export const loadCommitmentRows = async (tx: TransactionPort, storeId: string, unitType: InventoryUnitType, unitId: string): Promise<CommitmentRow[]> => {
  const rows = await tx.query<Row>(
      `SELECT r."sessionId",r."sourceType",r."tableId",t."tableName",
              (r."quantity"-r."consumedQty"-r."releasedQty") AS "outstanding",
              r."createdBy" AS "reservedBy",r."createdAt",
              s."status" AS "sessionStatus",s."openedBy" AS "sessionOpenedBy",s."assignedTo" AS "sessionAssignedTo",s."openedAt" AS "sessionOpenedAt",
              s."updatedAt" AS "sessionUpdatedAt",
              NULLIF(TRIM(COALESCE(c."clientName", '') || ' ' || COALESCE(c."clientLastName", '')), '') AS "sessionCustomerName",
              p."createdBy" AS "pendingCreatedBy",p."claimedBy" AS "pendingClaimedBy",p."ticket" AS "pendingTicket",
              p."customerName" AS "pendingCustomerName",p."reference" AS "pendingReference",p."status" AS "pendingStatus",
              p."createdAt" AS "pendingCreatedAt",p."updatedAt" AS "pendingUpdatedAt"
         FROM ${tx.table('inventory_reservations')} AS r
         LEFT JOIN ${tx.table('store_tables')} AS t ON t."tableId"=r."tableId"
         LEFT JOIN ${tx.table('table_sessions')} AS s ON s."sessionId"=r."sessionId" AND s."idStore"=r."idStore" AND r."sourceType"<>'PENDING_SALE_LINE'
         LEFT JOIN ${tx.table('clients')} AS c ON c."cliId"=s."clientId" AND c."idStore"=r."idStore"
         LEFT JOIN ${tx.table('pending_sales')} AS p ON p."id"=r."sessionId" AND p."idStore"=r."idStore" AND r."sourceType"='PENDING_SALE_LINE'
        WHERE r."idStore"=:store AND r."status"='ACTIVE' AND r."unitType"=:unitType AND r."unitId"=:unitId
          AND r."sourceType" NOT IN ('LOT_HOLD','WALLET_CHECKOUT_LINE') AND (r."quantity"-r."consumedQty"-r."releasedQty")>0
        ORDER BY r."createdAt",r."sessionId"`, { store: storeId, unitType, unitId })

  return rows.map((row): CommitmentRow => ({
      sessionId: String(row.sessionId),
      sourceType: String(row.sourceType),
      tableId: text(row.tableId),
      tableName: text(row.tableName),
      outstanding: Number(row.outstanding ?? 0),
      reservedBy: text(row.reservedBy),
      createdAt: iso(row.createdAt),
      sessionStatus: text(row.sessionStatus),
      sessionOpenedBy: text(row.sessionOpenedBy),
      sessionAssignedTo: text(row.sessionAssignedTo),
      sessionOpenedAt: optionalTimestamp(row.sessionOpenedAt),
      pendingCreatedBy: text(row.pendingCreatedBy),
      pendingClaimedBy: text(row.pendingClaimedBy),
      pendingTicket: text(row.pendingTicket),
      pendingCustomerName: text(row.pendingCustomerName),
      pendingReference: text(row.pendingReference),
      sessionUpdatedAt: optionalTimestamp(row.sessionUpdatedAt),
      sessionCustomerName: text(row.sessionCustomerName),
      pendingStatus: text(row.pendingStatus),
      pendingCreatedAt: optionalTimestamp(row.pendingCreatedAt),
      pendingUpdatedAt: optionalTimestamp(row.pendingUpdatedAt)
  }))
}

/**
 * The same rows for a product WITHOUT stock control, read from the order lines: it reserves nothing, yet whoever
 * sells needs to know where the units already sent are. Read-only (the anomaly release works on reservations only).
 * Plain SQL: joins tabs, lines, tables and customers in the caller's transaction; the waitlist cart is JSON text.
 */
export const loadOpenOrderRows = async (tx: TransactionPort, storeId: string, pId: string): Promise<CommitmentRow[]> => {
  const blank = {
    tableId: null, tableName: null, sessionStatus: null, sessionOpenedBy: null, sessionAssignedTo: null, sessionOpenedAt: null,
    sessionUpdatedAt: null, sessionCustomerName: null, pendingCreatedBy: null, pendingClaimedBy: null, pendingTicket: null,
    pendingCustomerName: null, pendingReference: null, pendingStatus: null, pendingCreatedAt: null, pendingUpdatedAt: null
  }
  const lines = await tx.query<Row>(
      `SELECT i."sessionId",s."tableId",t."tableName",i."quantity" AS "outstanding",i."addedBy" AS "reservedBy",i."addedAt" AS "createdAt",
              s."status" AS "sessionStatus",s."openedBy" AS "sessionOpenedBy",s."assignedTo" AS "sessionAssignedTo",s."openedAt" AS "sessionOpenedAt",
              s."updatedAt" AS "sessionUpdatedAt",
              NULLIF(TRIM(COALESCE(c."clientName", '') || ' ' || COALESCE(c."clientLastName", '')), '') AS "sessionCustomerName"
         FROM ${tx.table('table_session_items')} AS i
         JOIN ${tx.table('table_sessions')} AS s ON s."sessionId"=i."sessionId" AND s."idStore"=i."idStore"
         LEFT JOIN ${tx.table('store_tables')} AS t ON t."tableId"=s."tableId"
         LEFT JOIN ${tx.table('clients')} AS c ON c."cliId"=s."clientId" AND c."idStore"=i."idStore"
        WHERE i."idStore"=:store AND i."status"='ACTIVE' AND s."status" IN ('OPEN','PAYMENT_PENDING') AND i."pId"=:pId AND i."quantity">0
        ORDER BY i."addedAt",i."sessionId"`, { store: storeId, pId })
  const orders = await tx.query<Row>(
      `SELECT "id","snapshot","createdBy","claimedBy","ticket","customerName","reference","status","createdAt","updatedAt" FROM ${tx.table('pending_sales')}
        WHERE "idStore"=:store AND "status" IN ('PENDING','IN_PROGRESS') AND "snapshot" LIKE :like ORDER BY "createdAt","id"`, { store: storeId, like: `%${pId}%` })

  return [
    ...lines.map((row): CommitmentRow => ({
      ...blank,
      sessionId: String(row.sessionId),
      sourceType: 'TABLE_SESSION_ITEM',
      tableId: text(row.tableId),
      tableName: text(row.tableName),
      outstanding: Number(row.outstanding ?? 0),
      reservedBy: text(row.reservedBy),
      createdAt: iso(row.createdAt),
      sessionStatus: text(row.sessionStatus),
      sessionOpenedBy: text(row.sessionOpenedBy),
      sessionAssignedTo: text(row.sessionAssignedTo),
      sessionOpenedAt: optionalTimestamp(row.sessionOpenedAt),
      sessionUpdatedAt: optionalTimestamp(row.sessionUpdatedAt),
      sessionCustomerName: text(row.sessionCustomerName)
    })),
    ...orders.map((row): CommitmentRow => ({
      ...blank,
      sessionId: String(row.id),
      sourceType: 'PENDING_SALE_LINE',
      outstanding: pendingOrderProducts(row.snapshot).get(pId) ?? 0,
      reservedBy: text(row.createdBy),
      createdAt: iso(row.createdAt),
      pendingCreatedBy: text(row.createdBy),
      pendingClaimedBy: text(row.claimedBy),
      pendingTicket: text(row.ticket),
      pendingCustomerName: text(row.customerName),
      pendingReference: text(row.reference),
      pendingStatus: text(row.status),
      pendingCreatedAt: optionalTimestamp(row.createdAt),
      pendingUpdatedAt: optionalTimestamp(row.updatedAt)
    })).filter(row => row.outstanding > 0)
  ]
}

const viewDetail = ({ handlerIds, ...detail }: NonNullable<CommitmentEntry['detail']>, names: Map<string, string | null>) => ({
  ...detail,
  handlers: handlerIds.map(userId => ({ userId, name: names.get(userId) ?? null }))
})

/**
 * Where the committed units of a product/extra are (open table tabs and POS waitlist),
 * with access decided per origin for the viewer. Read-only, one read transaction (consistent
 * snapshot); denied origins carry only source + quantity.
 */
export class LocateCommitmentsUseCase {
  constructor (private readonly storeId: string, private readonly read: Reader) {}

  async execute (input: { unitType: string; unitId: string }, viewer: CommitmentViewer & { isOwner?: boolean }): Promise<CommitmentLocatorView> {
    const unitType: InventoryUnitType = input.unitType === 'EXTRA' ? 'EXTRA' : 'PRODUCT'
    const unitId = String(input.unitId ?? '').trim()

    if (!UNIT_ID.test(unitId)) throw new CommitmentLocatorError('INVALID_UNIT', 'Producto no válido.')

    const { rows, stock, held, collecting } = await this.read(async tx => {
      const [stock] = unitType === 'PRODUCT'
        ? await tx.query<Row>(`SELECT "stock","manageStock" FROM ${tx.table('product_models')} WHERE "pId"=:unitId`, { unitId })
        : await tx.query<Row>(`SELECT "stock","manageStock" FROM ${tx.table('products_extras')} WHERE "exPid"=:unitId`, { unitId })
      // Un producto sin control de inventario no reserva: sus unidades en pedidos se leen de las líneas.
      const rows = unitType === 'PRODUCT' && stock !== undefined && !isManaged(stock.manageStock)
        ? await loadOpenOrderRows(tx, this.storeId, unitId)
        : await loadCommitmentRows(tx, this.storeId, unitType, unitId)
      // Unidades apartadas de un lote (daño, vencimiento): no son de ninguna cuenta, pero tampoco se pueden vender. Aparte, las de ventas que esperan el pago de su QR.
      const [hold] = await tx.query<Row>(`SELECT COALESCE(SUM(CASE WHEN "sourceType"='LOT_HOLD' THEN "quantity"-"consumedQty"-"releasedQty" ELSE 0 END),0) AS "held",
          COALESCE(SUM(CASE WHEN "sourceType"='WALLET_CHECKOUT_LINE' THEN "quantity"-"consumedQty"-"releasedQty" ELSE 0 END),0) AS "collecting" FROM ${tx.table('inventory_reservations')}
        WHERE "idStore"=:store AND "status"='ACTIVE' AND "unitType"=:unitType AND "unitId"=:unitId`, { store: this.storeId, unitType, unitId })

      return { rows, stock, held: Number(hold?.held ?? 0), collecting: Number(hold?.collecting ?? 0) }
    })
    const entries = locateCommitments(rows, viewer)
    // Names only for what the viewer may see.
    const names = await handlerNames([...new Set(entries.flatMap(entry => entry.detail?.handlerIds ?? []))])
    const totalOutstanding = entries.reduce((sum, entry) => sum + entry.outstanding, 0)
    const onHand = Number(stock?.stock ?? 0)
    const managed = isManaged(stock?.manageStock)

    return {
      unitType,
      unitId,
      onHand,
      reserved: totalOutstanding,
      held,
      collecting,
      available: onHand - totalOutstanding - held - collecting,
      managed,
      inconsistent: managed && totalOutstanding > onHand,
      totalOutstanding,
      deniedOutstanding: entries.filter(entry => entry.access === 'DENIED').reduce((sum, entry) => sum + entry.outstanding, 0),
      viewerIsSuperAdmin: viewer.isOwner === true,
      viewerHasFullAccess: viewer.scopes.tables === 'ALL' && viewer.scopes.orders === 'ALL',
      entries: entries.map(({ detail, ...entry }) => ({
        ...entry,
        detail: detail ? viewDetail(detail, names) : null
      }))
    }
  }
}
