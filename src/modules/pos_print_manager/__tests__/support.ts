import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
 defaultProfile, Device, Driver, PrintError, SubmitResult
} from '../domain/types'
import { validateRequest } from '../domain/validation'
import { loadConfig, ManagerConfig } from '../main/config'

export const silent = { info: (): void => undefined, warn: (): void => undefined, error: (): void => undefined }
export const tempDir = (): string => mkdtempSync(join(tmpdir(), 'pos-print-'))

/** Config isolated from the developer machine: temp app_data, no .env influence. */
export const testConfig = (env: NodeJS.ProcessEnv = {}): ManagerConfig => ({ ...loadConfig({ PRINT_MANAGER_CONFIG_DIR: tempDir(), PRINT_MANAGER_VIRTUAL_DIR: tempDir(), ...env }), port: 0 })

export const cups = (name: string, description = '', extra: Partial<Device> = {}): Device =>
  ({ name, target: name, transport: 'cups', description, profile: defaultProfile, state: 'ready', ...extra })

export interface FakeDriver extends Driver { jobs: Array<{ device: Device; bytes: Buffer; jobId: string }>; listCalls: number; cleared: string[]; removed: string[] }
export function fakeDriver(devices: Device[], opts: { name?: string; delayMs?: number; fail?: (device: Device) => PrintError | undefined } = {}): FakeDriver {
  const driver: FakeDriver = {
    name: opts.name ?? 'fake', jobs: [], listCalls: 0, cleared: [], removed: [],
    async removePrinter(device) { driver.removed.push(device.name) },
    async clearQueue(device) { driver.cleared.push(device.name) },
    async list() { driver.listCalls++

 return devices },
    async submit(device, bytes, jobId): Promise<SubmitResult> {
      if (opts.delayMs) await new Promise(r => setTimeout(r, opts.delayMs))
      const err = opts.fail?.(device)

      if (err) throw err
      driver.jobs.push({ device, bytes, jobId })

      return { state: 'accepted', reference: jobId }
    }
  }

  return driver
}

export const req = (payload: unknown[], printer = 'P', textSpecial = false) => validateRequest({ printer, payload, textSpecial }, 2500)

export const count = (buf: Buffer, seq: number[]): number => {
  let n = 0

  for (let i = buf.indexOf(Buffer.from(seq)); i >= 0; i = buf.indexOf(Buffer.from(seq), i + 1)) n++

  return n
}
