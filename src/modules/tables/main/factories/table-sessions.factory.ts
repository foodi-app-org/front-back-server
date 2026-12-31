import { randomUUID } from 'node:crypto'

import type { TableSessionSettlement } from '@modules/status_order/application/register-sale/register-sale.ports'
import { handlesTab, isPersonId } from '@shared/infrastructure/authorization/visibility-scope'
import type { Transaction } from 'sequelize'

import { TableSessionService } from '../../application/table-sessions.service'
import { failSession, type TableEventType } from '../../domain/table-session'
import { SequelizeSessionCatalog } from '../../infrastructure/catalog/sequelize-session-catalog'
import { busTableActivityPublisher } from '../../infrastructure/realtime/table-activity'
import { SequelizeTableSessionRepository } from '../../infrastructure/repositories/sequelize-table-session.repository'

export function TableSessionsFactory (storeId: string): TableSessionService {
  return new TableSessionService(storeId, new SequelizeTableSessionRepository(storeId), new SequelizeSessionCatalog(storeId), busTableActivityPublisher)
}

type SettledSession = { status?: string, saleReference?: string | null, assignedTo?: string | null, openedBy?: string | null } | null

function settledAttendant (session: SettledSession, saleReference: string): string | null {
  if (session?.status !== 'CLOSED' || session.saleReference !== saleReference) return null
  if (isPersonId(session.assignedTo)) return session.assignedTo.trim()

  return isPersonId(session.openedBy) ? session.openedBy.trim() : null
}

/** The closed tab preserves its operational assignee independently of its cashier. */
export async function findSettledTableAttendant (storeId: string, sessionId: string, saleReference: string): Promise<string | null> {
  const session = await new SequelizeTableSessionRepository(storeId).read(tx => tx.findSession(sessionId))

  return settledAttendant(session, saleReference)
}

/**
 * Per-request loader: every attendant lookup queued in the same tick (one per sale in a list)
 * shares a single read transaction instead of opening one each.
 */
export function settledTableAttendantLoader (storeId: string): (sessionId: string, saleReference: string) => Promise<string | null> {
  let queue: Array<{ sessionId: string, saleReference: string, resolve: (actorId: string | null) => void, reject: (error: unknown) => void }> = []
  const flush = async (): Promise<void> => {
    const batch = queue

    queue = []
    try {
      const sessions = await new SequelizeTableSessionRepository(storeId).read(async tx => {
        const found = new Map<string, SettledSession>()

        for (const sessionId of new Set(batch.map(entry => entry.sessionId))) found.set(sessionId, await tx.findSession(sessionId))

        return found
      })

      for (const entry of batch) entry.resolve(settledAttendant(sessions.get(entry.sessionId) ?? null, entry.saleReference))
    } catch (error) {
      for (const entry of batch) entry.reject(error)
    }
  }

  return async (sessionId, saleReference) => await new Promise<string | null>((resolve, reject) => {
    queue.push({ sessionId, saleReference, resolve, reject })
    if (queue.length === 1) void Promise.resolve().then(flush)
  })
}

/**
 * Settlement port for RegisterSaleUseCase: closes the tab inside the SALE transaction
 * (same Sequelize transaction → sale, stock, cash, accounting and tab commit together).
 * Its audit events are written in that transaction; realtime is published by the sale
 * after commit (publishTableSale), never before.
 */
export function tableSessionSettlement (storeId: string, viewer?: { id: string; scope: 'ALL' | 'OWN' }): TableSessionSettlement {
  const repository = new SequelizeTableSessionRepository(storeId)
  const catalog = new SequelizeSessionCatalog(storeId)

  return {
    consume: async (input, tx) => {
      const bound = repository.bind(tx)

      // OWN scope cannot charge another employee's tab (visibility policy, anti-IDOR). The row lock
      // serializes with assignTableSession: a reassignment cannot slip between this check and the charge.
      if (viewer?.scope === 'OWN') {
        const session = await bound.lockSession(input.sessionId)

        if (session && !handlesTab(session, viewer.id)) failSession('TABLE_SESSION_FORBIDDEN', 'Esta cuenta la atiende otro empleado')
      }
      // Clear, early rejections (prices changed, inactive product, empty tab) before the sale prices its lines.
      await TableSessionService.assertChargeable(bound, {
        ...input,
        currentPrice: pId => catalog.productPriceIn(pId, tx as Transaction),
        currentExtraPrice: (pId, exPid) => catalog.extraPriceIn(pId, exPid, tx as Transaction),
        currentTaxKey: pId => catalog.productTaxKeyIn(pId, tx as Transaction)
      })

      return await TableSessionService.consume(bound, input)
    },
    // Sale snapshot of a grouped tab: "Mesa 1 + Mesa 4" (the column holds 100 characters).
    groupName: async (sessionId, tx) => {
      const bound = repository.bind(tx)
      const links = await bound.listLinks([sessionId])

      if (links.length === 0) return null
      const session = await bound.findSession(sessionId)

      if (!session) return null
      const tables = await Promise.all([session.tableId, ...links.map(link => link.tableId)].map(tableId => bound.findTable(tableId)))

      return tables.map(table => table?.tableName ?? 'Mesa').join(' + ').slice(0, 100)
    },
    // A table joined to another table's tab ("unificar mesas") is charged through that tab too.
    hasOpenTab: async (tableId, tx) => {
      const bound = repository.bind(tx)

      return (await bound.findActiveByTable(tableId)) !== null || (await bound.findActiveLink(tableId)) !== null
    },
    settle: async (input, tx) => {
      const { session, events } = await TableSessionService.settle(repository.bind(tx), {
        ...input,
        storeId,
        currentPrice: pId => catalog.productPriceIn(pId, tx as Transaction),
        currentExtraPrice: (pId, exPid) => catalog.extraPriceIn(pId, exPid, tx as Transaction),
        currentTaxKey: pId => catalog.productTaxKeyIn(pId, tx as Transaction)
      })

      return { version: session.version, events: events.map(event => ({ eventId: event.eventId, type: event.type, version: event.version, occurredAt: event.occurredAt, tableId: event.tableId })) }
    }
  }
}

/**
 * Post-commit realtime for a sale registered on a table. The tab events are the ones
 * persisted by the settlement (same eventId as the audit trail); the sale event is extra.
 */
export function publishTableSaleActivity (event: {
  storeId: string
  tableId: string
  sessionId: string | null
  saleId: string
  saleReference: string
  version: number | null
  actorId: string | null
  sessionEvents?: Array<{ eventId: string; type: string; version: number; occurredAt: string; tableId?: string }>
}): void {
  const actorId = event.actorId ?? 'system'

  for (const persisted of event.sessionEvents ?? []) {
    busTableActivityPublisher.publish({
      // Joined tables freed by the sale carry their own table: every floor refreshes it.
      eventId: persisted.eventId, eventType: persisted.type as TableEventType, storeId: event.storeId, tableId: persisted.tableId ?? event.tableId,
      sessionId: event.sessionId, saleId: event.saleId, version: persisted.version, occurredAt: persisted.occurredAt, actorId
    })
  }
  // Not a session state change (no version): lets clients refresh sales of this table.
  busTableActivityPublisher.publish({
    eventId: randomUUID(), eventType: 'TABLE_SALE_REGISTERED', storeId: event.storeId, tableId: event.tableId,
    sessionId: event.sessionId, saleId: event.saleId, version: null, occurredAt: new Date().toISOString(), actorId
  })
}
