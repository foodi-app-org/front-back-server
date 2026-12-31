import { randomUUID } from 'node:crypto'
import { promises as fs, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { PrintManager } from '../application/manager'
import type { ConfigStore } from '../infrastructure/config-store'

/** Published for out-of-process clients: the port may be OS-assigned when the preferred one is taken. */
export interface RuntimeInfo { service: 'pos-print-manager'; port: number; pid: number; startedAt: string }

export interface ActivePrintManager { manager: PrintManager; port: number; store?: ConfigStore }
let active: ActivePrintManager | undefined

/** The manager running in this process (the backend adapter uses it directly, no HTTP, no fixed port). */
export const activePrintManager = (): ActivePrintManager | undefined => active
export function setActivePrintManager(manager: PrintManager, port: number, store?: ConfigStore): void { active = { manager, port, store } }
export function clearActivePrintManager(manager: PrintManager): void { if (active?.manager === manager) active = undefined }

export async function writeRuntime(file: string, port: number): Promise<void> {
  const info: RuntimeInfo = { service: 'pos-print-manager', port, pid: process.pid, startedAt: new Date().toISOString() }

  await fs.mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = join(dirname(file), `.runtime-${randomUUID()}.tmp`)

  await fs.writeFile(tmp, JSON.stringify(info), { mode: 0o600, flag: 'wx' })
  await fs.rename(tmp, file)
}

/** Removes the file only if it still belongs to this process (a newer instance may have replaced it). */
export async function removeRuntime(file: string): Promise<void> {
  const info = readRuntime(file)

  if (info?.pid === process.pid) await fs.unlink(file).catch(() => undefined)
}

export function readRuntime(file: string): RuntimeInfo | undefined {
  try {
    const info = JSON.parse(readFileSync(file, 'utf8')) as RuntimeInfo

    return info.service === 'pos-print-manager' && Number.isInteger(info.port) && info.port > 0 && info.port < 65536 ? info : undefined
  } catch { return undefined }
}
