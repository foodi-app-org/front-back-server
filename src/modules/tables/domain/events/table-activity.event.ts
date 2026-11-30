import type { DomainEvent } from '@shared/domain/EventBus'

import type { TableActivityEvent } from '../../application/table-sessions.ports'

export const TABLE_ACTIVITY_EVENT = 'tables.activity'

/** Committed table activity (published only after the writing transaction commits). */
export interface TableActivityDomainEvent extends DomainEvent<TableActivityEvent> {
  readonly name: typeof TABLE_ACTIVITY_EVENT
  readonly payload: TableActivityEvent
}
