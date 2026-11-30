import type { PubSub } from 'graphql-subscriptions'

const MAX_QUEUED = 200

/**
 * Per-subscriber stream of ONE store's topic: `ready()` first (clients resync on it
 * after every (re)connection), then every event in order. Events are not coalesced;
 * if a slow client overflows the queue it receives a fresh `ready()` instead.
 */
export async function storeEventStream<T> (pubsub: PubSub, topic: string, belongs: (event: T) => boolean, ready: () => T): Promise<AsyncIterableIterator<T>> {
  let closed = false
  let wake: (() => void) | undefined
  let queue: T[] = [ready()]
  const notify = (): void => { const resolve = wake; wake = undefined; resolve?.() }

  const subscription = await pubsub.subscribe(topic, (event: T) => {
    if (closed || !belongs(event)) return
    queue.push(event)
    if (queue.length > MAX_QUEUED) queue = [ready()]
    notify()
  })

  const cleanup = (): void => {
    if (closed) return
    closed = true
    queue = []
    try { pubsub.unsubscribe(subscription) } finally { notify() }
  }

  const iterator: AsyncIterableIterator<T> = {
    [Symbol.asyncIterator] () { return iterator },
    async next () {
      while (!closed && queue.length === 0) await new Promise<void>(resolve => { wake = resolve })
      if (closed) return { done: true, value: undefined }

      return { done: false, value: queue.shift()! }
    },
    async return () { cleanup(); return { done: true, value: undefined } },
    async throw (error?: unknown) { cleanup(); throw error }
  }

  return iterator
}
