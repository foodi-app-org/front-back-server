import type { PubSub } from 'graphql-subscriptions'

import type { DomainSubscriber } from '@shared/domain/EventBus'

import { TABLE_ACTIVITY_EVENT, type TableActivityDomainEvent } from '../../domain/events/table-activity.event'
import { tableActivityTopic } from '../realtime/table-activity'

/** Registered explicitly in server.ts: committed table activity → tenant topic. */
export function tableActivitySubscriber (pubsub: PubSub): DomainSubscriber<TableActivityDomainEvent> {
  return {
    eventName: TABLE_ACTIVITY_EVENT,
    options: { type: 'light', concurrency: 1, retry: 0 },
    handler: async event => {
      await pubsub.publish(tableActivityTopic(event.payload.storeId), event.payload)
    }
  }
}
