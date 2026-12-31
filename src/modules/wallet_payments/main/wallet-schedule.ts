/** Agenda por comercio: quien crea un cobro despierta al proceso de fondo. Sin proceso, no hace nada. */
export const SWEEP_MS = 5 * 60_000
const timers = new Map<string, { at: number, timer: NodeJS.Timeout }>()
let runner: ((storeId: string) => Promise<void>) | null = null

export const walletStopped = (): boolean => runner === null
export const startWalletSchedule = (run: (storeId: string) => Promise<void>): void => { runner = run }
export const stopWalletSchedule = (): void => {
  runner = null
  for (const { timer } of timers.values()) clearTimeout(timer)
  timers.clear()
}

export const scheduleWallet = (storeId: string, atMs = Date.now()): void => {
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
