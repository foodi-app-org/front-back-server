/**
 * Un trabajo a la vez por llave y, en espera, solo el más reciente: quien edita rápido no deja ensayos en fila. La vista
 * previa ensaya con el candado de escritura tomado; sin esto, repetirla frenaría a las demás cajas.
 */
export class LatestOnly {
  private readonly lanes = new Map<string, { running: Promise<unknown>, cancelWaiting: (() => void) | null }>()

  constructor (private readonly superseded: () => Error) {}

  async run<T> (key: string, work: () => Promise<T>): Promise<T> {
    for (let lane = this.lanes.get(key); lane; lane = this.lanes.get(key)) {
      lane.cancelWaiting?.()
      const current = lane

      await new Promise<void>((resolve, reject) => {
        const mine = (): void => { reject(this.superseded()) }

        current.cancelWaiting = mine
        void current.running.finally(() => { if (current.cancelWaiting === mine) resolve() })
      })
    }
    const running = work()
    const lane = { running: running.catch(() => undefined), cancelWaiting: null }

    this.lanes.set(key, lane)
    try {
      return await running
    } finally {
      if (this.lanes.get(key) === lane) this.lanes.delete(key)
    }
  }
}
