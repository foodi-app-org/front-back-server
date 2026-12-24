/** Small in-memory cache that also joins identical requests in flight. Failures are not kept. */
export class TtlCache<T> {
  private readonly entries = new Map<string, { expiresAt: number, value: Promise<T> }>()

  constructor (private readonly ttlMs: number, private readonly maxEntries: number) {}

  async get (key: string, load: () => Promise<T>): Promise<T> {
    const found = this.entries.get(key)

    if (found && found.expiresAt > Date.now()) return await found.value
    const entry = this.store(key, load())

    try {
      return await entry.value
    } catch (error) {
      if (this.entries.get(key) === entry) this.entries.delete(key)
      throw error
    }
  }

  set (key: string, value: T): void { this.store(key, Promise.resolve(value)) }

  deleteByPrefix (prefix: string): void {
    for (const key of this.entries.keys()) if (key.startsWith(prefix)) this.entries.delete(key)
  }

  private store (key: string, value: Promise<T>): { expiresAt: number, value: Promise<T> } {
    const entry = { expiresAt: Date.now() + this.ttlMs, value }

    this.entries.delete(key)
    this.entries.set(key, entry)
    if (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value

      if (oldest !== undefined) this.entries.delete(oldest)
    }

    return entry
  }
}
