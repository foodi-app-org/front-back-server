import type { PubSub } from 'graphql-subscriptions'
import { listStoreIds } from '@shared/infrastructure/db/sequelize/store-ids'
import { LogWarning } from '@shared/utils/logger.utils'

import { safeError } from '../domain/wallet-payment'
import { isInstalled } from '../infrastructure/installed'
import { configureWallet, walletContext } from './wallet.factory'
import {
 scheduleWallet, startWalletSchedule, stopWalletSchedule, SWEEP_MS, walletStopped
} from './wallet-schedule'

const running = new Map<string, Promise<void>>()
const STOP_GRACE_MS = 5_000
const MIN_GAP_MS = 1_000
const warn = (storeId: string, error: unknown): void => { LogWarning(`[wallet-payments] ${storeId}: ${safeError(error)}`) }

/** Consulta y aplica lo vencido de un comercio, y agenda lo siguiente. Nunca dos pasadas a la vez. */
export async function runWallet (storeId: string): Promise<void> {
  const current = running.get(storeId)

  if (current) return await current
  const job = (async () => {
    try {
      if (!await isInstalled(storeId)) return
      const { service, repository } = walletContext(storeId)

      await service.sweep(error => { warn(storeId, error) })
      const next = await repository.nextDueMs()

      if (next !== null && !walletStopped()) scheduleWallet(storeId, Math.max(next, Date.now() + MIN_GAP_MS))
    } catch (error) { warn(storeId, error) }
  })().finally(() => { running.delete(storeId) })

  running.set(storeId, job)

  return await job
}

/** Al arrancar retoma los cobros que quedaron abiertos, también si el módulo se apagó después. */
export function startWallet (pubsub: PubSub): () => Promise<void> {
  configureWallet({ pubsub })
  startWalletSchedule(runWallet)
  const sweep = async (): Promise<void> => {
    for (const storeId of await listStoreIds()) {
      if (walletStopped()) return
      await runWallet(storeId)
    }
  }
  const safe = (): void => { void sweep().catch(error => { warn('*', error) }) }

  safe()
  const interval = setInterval(safe, SWEEP_MS)

  interval.unref?.()

  return async () => {
    stopWalletSchedule()
    clearInterval(interval)
    let timer: NodeJS.Timeout | undefined

    await Promise.race([Promise.allSettled([...running.values()]), new Promise(resolve => { timer = setTimeout(resolve, STOP_GRACE_MS) })])
    clearTimeout(timer)
  }
}
