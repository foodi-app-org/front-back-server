import {
 LogDanger, LogInfo, LogWarning
} from '../../../shared/utils/logger.utils'
import { PrintManager } from '../application/manager'
import { Driver, Logger } from '../domain/types'
import { ConfigStore } from '../infrastructure/config-store'
import {
 CupsDriver, TcpDriver, VirtualDriver, VirtualFault
} from '../infrastructure/drivers'
import { startHttp } from '../infrastructure/http'
import { WindowsDriver } from '../infrastructure/windows'
import {
 loadConfig, ManagerConfig, VIRTUAL_PRINTER
} from './config'
import {
 clearActivePrintManager, removeRuntime, setActivePrintManager, writeRuntime
} from './runtime'

export interface PrintManagerHandle { port: number; manager: PrintManager; store: ConfigStore; close(): Promise<void> }

export const projectLogger: Logger = { info: LogInfo, warn: LogWarning, error: LogDanger }

export function nativeDrivers(platform: NodeJS.Platform = process.platform): Driver[] {
  if (platform === 'darwin' || platform === 'linux') return [new CupsDriver()]
  if (platform === 'win32') return [new WindowsDriver()]

  return []
}

export async function startPrintManager(config: ManagerConfig = loadConfig(), logger: Logger = projectLogger, injectedDrivers?: Driver[], refreshMs = 30000): Promise<PrintManagerHandle | undefined> {
  if (!config.enabled) { logger.info('[print-manager] Disabled')

 return undefined }
  const drivers: Driver[] = injectedDrivers ?? []

  if (!injectedDrivers) {
    const native = nativeDrivers()

    if (!native.length) logger.warn(`[print-manager] No native spooler driver for ${process.platform}`)
    drivers.push(...native)
    if (config.tcp.length) drivers.push(new TcpDriver(config.tcp))
    if (config.virtual) {
      const fault = (process.env.PRINT_MANAGER_VIRTUAL_FAULT || 'none') as VirtualFault

      drivers.push(new VirtualDriver(config.virtualDirectory, undefined, { retentionMs: config.virtualRetentionMs, maxFiles: config.virtualMaxFiles, fault, deviceName: VIRTUAL_PRINTER }))
    }
  }
  const store = new ConfigStore(config.configFile, logger)

  await store.load()
  const manager = new PrintManager(drivers, config, logger, store)
  const http = await startHttp(manager, config, logger, store)

  logger.info(`[print-manager] Listening on localhost:${http.port}`)
  setActivePrintManager(manager, http.port, store)
  await writeRuntime(config.runtimeFile, http.port).catch(() => logger.warn('[print-manager] Could not write runtime.json; out-of-process clients will use the preferred port'))

  // Plug-and-play: periodic re-discovery logs connections/disconnections without per-request OS calls.
  let known: string[] | undefined
  const refresh = async (): Promise<void> => {
    manager.invalidate()
    try {
      const names = await manager.list()

      if (!known) logger.info(`[print-manager] ${names.length} printer(s) available`)
      else {
        const added = names.filter(n => !known!.includes(n)), removed = known.filter(n => !names.includes(n))

        if (added.length || removed.length) logger.info(`[print-manager] printers changed: +${added.length} -${removed.length}`)
      }
      known = names
    } catch { logger.warn('[print-manager] Discovery failed; /printers will retry') }
  }

  void refresh()
  const timer = refreshMs > 0 ? setInterval(() => { void refresh() }, refreshMs) : undefined

  timer?.unref()

  return {
    port: http.port, manager, store,
    close: async () => {
      if (timer) clearInterval(timer)
      clearActivePrintManager(manager)
      await removeRuntime(config.runtimeFile)
      await http.close()
    }
  }
}

// Managed startup for the host application: nonfatal, idempotent and safe on shutdown during startup.
let pending: Promise<PrintManagerHandle | undefined> | undefined
let stopping = false

export function bootstrapPrintManager(logger: Logger = projectLogger): Promise<PrintManagerHandle | undefined> {
  if (stopping) return Promise.resolve(undefined)
  if (!pending) {
    pending = Promise.resolve().then(() => startPrintManager(loadConfig(), logger)).catch(e => {
      logger.error(`[print-manager] Startup failed (the POS keeps running): ${e instanceof Error ? e.message : 'unknown error'}`)

      return undefined
    })
  }

  return pending
}

/** Drains in-flight jobs, bounded so process shutdown is never blocked by a printer. */
export async function stopPrintManager(maxWaitMs = 3000): Promise<void> {
  stopping = true
  const handle = await pending

  if (!handle) return
  let timer: ReturnType<typeof setTimeout> | undefined

  await Promise.race([handle.close(), new Promise<void>(resolve => { timer = setTimeout(resolve, maxWaitMs) })])
  if (timer) clearTimeout(timer)
}
