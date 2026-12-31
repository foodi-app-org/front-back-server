import { GraphQLError } from 'graphql'
import { LogWarning } from '@shared/utils/logger.utils'

/**
 * Re-checks the access of an open subscription before delivering each event. A denial (GraphQLError) ends this
 * subscription, without closing the socket shared by the others. A failed check that is not a denial (database busy)
 * drops only that event: the client does not resubscribe by itself after an error.
 */
export function authorizedEvents<T, R> (source: AsyncIterator<T>, recheck: () => Promise<unknown>, view: (event: T) => R): AsyncIterableIterator<R> {
  const iterator: AsyncIterableIterator<R> = {
    [Symbol.asyncIterator] () { return iterator },
    async next () {
      for (;;) {
        const item = await source.next()

        if (item.done === true) return { done: true, value: undefined }
        try {
          await recheck()

          return { done: false, value: view(item.value) }
        } catch (error) {
          if (error instanceof GraphQLError) {
            await source.return?.()

            return { done: true, value: undefined }
          }
          LogWarning(`[ws] evento descartado: no se pudo verificar el acceso: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    },
    async return () { await source.return?.()

 return { done: true, value: undefined } },
    async throw (error?: unknown) { await source.return?.(); throw error }
  }

  return iterator
}
