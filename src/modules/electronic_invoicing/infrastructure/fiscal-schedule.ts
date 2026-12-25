/** Agenda de la cola fiscal por comercio. Quien confirma una venta solo la despierta; el trabajo lo registra `main`. */
export const SWEEP_MS = 5 * 60_000
const timers = new Map<string, { at: number, timer: NodeJS.Timeout }>()
let runner: ((storeId: string) => Promise<void>) | null = null

export const scheduleStopped = (): boolean => runner === null
export const startSchedule = (run: (storeId: string) => Promise<void>): void => { runner = run }
export const stopSchedule = (): void => {
  runner = null
  for (const { timer } of timers.values()) clearTimeout(timer)
  timers.clear()
}

/** Programa la próxima pasada (se queda con la más cercana). No bloquea ni lanza; sin worker no hace nada. */
export const scheduleFiscal = (storeId: string, atMs = Date.now()): void => {
  if (!runner) return
  const current = timers.get(storeId)

  if (current && current.at <= atMs) return
  if (current) clearTimeout(current.timer)
  const timer = setTimeout(() => {
    timers.delete(storeId)
    void runner?.(storeId)
  }, Math.min(Math.max(0, atMs - Date.now()), SWEEP_MS))

  timer.unref?.()
  timers.set(storeId, { at: atMs, timer })
}
