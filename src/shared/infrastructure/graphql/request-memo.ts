/**
 * Memoizes a read for the lifetime of one GraphQL request (the context object).
 *
 * A listing resolves the same field for every row; when many rows point at the same record
 * (the status of an order, the user who sold it, the store) the record is read once per
 * request instead of once per row. Nothing is shared between requests or users: the cache
 * hangs from the request's own context and is collected with it.
 *
 * A failed read is not kept, so one transient error does not fail every later row.
 */
const requests = new WeakMap<object, Map<string, Promise<unknown>>>()

export function memoPerRequest<T> (context: object, namespace: string, key: string, load: () => Promise<T>): Promise<T> {
  let entries = requests.get(context)

  if (!entries) {
    entries = new Map()
    requests.set(context, entries)
  }
  const id = `${namespace}\u0000${key}`
  const cached = entries.get(id)

  if (cached) return cached as Promise<T>
  const pending = load()

  entries.set(id, pending)
  pending.catch(() => { if (entries.get(id) === pending) entries.delete(id) })

  return pending
}
