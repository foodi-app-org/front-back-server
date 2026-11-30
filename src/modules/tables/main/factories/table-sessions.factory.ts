import { randomUUID } from 'node:crypto'

import type { Transaction } from 'sequelize'

import type { TableSessionSettlement } from '@modules/status_order/application/register-sale/register-sale.ports'

import { TableSessionService } from '../../application/table-sessions.service'
import type { TableEventType } from '../../domain/table-session'
import { SequelizeSessionCatalog } from '../../infrastructure/catalog/sequelize-session-catalog'
import { busTableActivityPublisher } from '../../infrastructure/realtime/table-activity'
import { SequelizeTableSessionRepository } from '../../infrastructure/repositories/sequelize-table-session.repository'

export function TableSessionsFactory (storeId: string): TableSessionService {
  return new TableSessionService(storeId, new SequelizeTableSessionRepository(storeId), new SequelizeSessionCatalog(storeId), busTableActivityPublisher)
}

/**
 * Settlement port for RegisterSaleUseCase: closes the tab inside the SALE transaction
 * (same Sequelize transaction → sale, stock, cash, accounting and tab commit together).
 * Its audit events are written in that transaction; realtime is published by the sale
 * after commit (publishTableSale), never before.
 */
export function tableSessionSettlement (storeId: string): TableSessionSettlement {
  const repository = new SequelizeTableSessionRepository(storeId)
  const catalog = new SequelizeSessionCatalog(storeId)

  return {
    consume: async (input, tx) => { await TableSessionService.consume(repository.bind(tx), input) },
    settle: async (input, tx) => {
      const { session, events } = await TableSessionService.settle(repository.bind(tx), {
        ...input,
        storeId,
        currentPrice: pId => catalog.productPriceIn(pId, tx as Transaction),
        currentExtraPrice: (pId, exPid) => catalog.extraPriceIn(pId, exPid, tx as Transaction)
      })

      return { version: session.version, events: events.map(event => ({ eventId: event.eventId, type: event.type, version: event.version, occurredAt: event.occurredAt })) }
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
  sessionEvents?: Array<{ eventId: string; type: string; version: number; occurredAt: string }>
}): void {
  const actorId = event.actorId ?? 'system'
  for (const persisted of event.sessionEvents ?? []) {
    busTableActivityPublisher.publish({
      eventId: persisted.eventId, eventType: persisted.type as TableEventType, storeId: event.storeId, tableId: event.tableId,
      sessionId: event.sessionId, saleId: event.saleId, version: persisted.version, occurredAt: persisted.occurredAt, actorId
    })
  }
  // Not a session state change (no version): lets clients refresh sales of this table.
  busTableActivityPublisher.publish({
    eventId: randomUUID(), eventType: 'TABLE_SALE_REGISTERED', storeId: event.storeId, tableId: event.tableId,
    sessionId: event.sessionId, saleId: event.saleId, version: null, occurredAt: new Date().toISOString(), actorId
  })
}
