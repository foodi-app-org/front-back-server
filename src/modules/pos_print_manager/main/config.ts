import { isIP } from 'node:net'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { parseProfilePatch } from '../domain/profile-schema'
import {
 defaultProfile, Device, PrinterProfile
} from '../domain/types'
import {
 int, object, string
} from '../domain/validation'

/**
 * Infrastructure settings. Every variable is optional: with no .env the manager runs in
 * automatic mode on localhost:8000. Workstation preferences live in config.json (ConfigStore).
 */
export interface ManagerConfig {
  enabled: boolean
  /** Preferred port (0 = always OS-assigned). */
  port: number
  /** When the preferred port belongs to another program, listen on an OS-assigned port instead of failing. */
  portFallback: boolean
  /** Actual port is published here for out-of-process clients. */
  runtimeFile: string
  origins: string[]
  token?: string
  allowBrowser: boolean
  /** Restrict native queues to these names (disables automatic eligibility). */
  queues: string[]
  discoverAll: boolean
  autoDiscover: boolean
  /** Keys explicitly set in PRINT_MANAGER_PROFILE. */
  envGlobal: Partial<PrinterProfile>
  /** PRINT_MANAGER_PROFILES[name] (and TCP `profile`). */
  envProfiles: Record<string, Partial<PrinterProfile>>
  virtual: boolean
  virtualDirectory: string
  virtualRetentionMs: number
  virtualMaxFiles: number
  configFile: string
  tcp: Device[]
  preferred?: string
  maxBody: number
  maxCommands: number
  maxPending: number
  maxPerPrinter: number
  maxRequests: number
  shutdownMs: number
  discoveryTtlMs: number
  jobHistory: number
}

function json<T>(v: string | undefined, fallback: T): T { return v === undefined || v === '' ? fallback : JSON.parse(v) as T }
function flag(v: string | undefined, fallback = false): boolean {
  if (v === undefined || v === '') return fallback
  if (v === 'true' || v === '1') return true
  if (v === 'false' || v === '0') return false
  throw Error('Invalid boolean environment setting')
}
function strArray(v: unknown): string[] {
  if (!Array.isArray(v) || v.some(x => typeof x !== 'string' || !x.trim() || x.length > 256 || /[\x00-\x1f\x7f]/.test(x))) throw Error('Invalid string array')

  return [...new Set(v as string[])]
}

/** Same base directory as uploaded images and the SQLite DB (~/app_data unless PATH_EXTERNAL_OS). */
export const appDataDir = (env: NodeJS.ProcessEnv = process.env): string => join(homedir(), env.PATH_EXTERNAL_OS || 'app_data')

export const VIRTUAL_PRINTER = 'Virtual Receipt Printer'

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ManagerConfig {
  const enabled = flag(env.PRINT_MANAGER_ENABLED, true)
  const envGlobal = parseProfilePatch(json(env.PRINT_MANAGER_PROFILE, {}))
  const envProfiles: Record<string, Partial<PrinterProfile>> = Object.create(null)

  for (const [name, p] of Object.entries(object(json(env.PRINT_MANAGER_PROFILES, {})))) envProfiles[name] = parseProfilePatch(p)
  const origins = strArray(json(env.PRINT_MANAGER_ORIGINS, []))

  for (const o of origins) { const u = new URL(o)

 if (!['http:', 'https:'].includes(u.protocol) || u.origin !== o) throw Error('Invalid allowed origin') }
  const allowBrowser = flag(env.PRINT_MANAGER_ALLOW_BROWSER)
  const token = env.PRINT_MANAGER_TOKEN || undefined

  if (token && (token.length < 24 || token.length > 1024)) throw Error('PRINT_MANAGER_TOKEN must have 24–1024 characters')
  if (allowBrowser && (!token || !origins.length)) throw Error('Browser mode requires a token and exact origins')
  const rawTcp = json<unknown>(env.PRINT_MANAGER_TCP, [])

  if (!Array.isArray(rawTcp)) throw Error('Invalid TCP configuration')
  if (rawTcp.length > 32) throw Error('Too many TCP printers')
  const tcp: Device[] = rawTcp.map(item => {
    const d = object(item)
    const name = string(d.name, 'TCP name', 128), target = string(d.host, 'TCP host', 64)

    if (!name.trim() || /[\x00-\x1f\x7f]/.test(name) || !isIP(target)) throw Error('TCP requires configured IP literal and name')
    if (d.profile !== undefined) envProfiles[name] = { ...envProfiles[name], ...parseProfilePatch(d.profile) }

    return { name, target, transport: 'tcp' as const, port: int(d.port ?? 9100, 'TCP port', 1, 65535), protocol: 'escpos' as const, profile: defaultProfile }
  })
  const queues = strArray(json(env.PRINT_MANAGER_QUEUES, []))
  const virtual = flag(env.PRINT_MANAGER_VIRTUAL)
  const discoverAll = flag(env.PRINT_MANAGER_DISCOVER_ALL)

  if (queues.length > 64 || new Set(tcp.map(d => d.name)).size !== tcp.length || new Set(tcp.map(d => `${d.target}:${d.port}`)).size !== tcp.length || tcp.some(d => queues.includes(d.name) || d.name === VIRTUAL_PRINTER)) throw Error('Duplicate or too many devices')
  const base = join(appDataDir(env), 'print-manager')

  return {
    enabled,
    port: int(Number(env.PRINT_MANAGER_PORT ?? 8000), 'port', 0, 65535),
    portFallback: flag(env.PRINT_MANAGER_PORT_FALLBACK, true),
    runtimeFile: join(env.PRINT_MANAGER_CONFIG_DIR ? resolve(env.PRINT_MANAGER_CONFIG_DIR) : base, 'runtime.json'),
    origins, token, allowBrowser, queues, discoverAll,
    autoDiscover: !discoverAll && !queues.length,
    envGlobal, envProfiles, virtual,
    virtualDirectory: env.PRINT_MANAGER_VIRTUAL_DIR ? resolve(env.PRINT_MANAGER_VIRTUAL_DIR) : join(base, 'virtual'),
    virtualRetentionMs: 24 * 60 * 60 * 1000,
    virtualMaxFiles: 200,
    configFile: join(env.PRINT_MANAGER_CONFIG_DIR ? resolve(env.PRINT_MANAGER_CONFIG_DIR) : base, 'config.json'),
    tcp,
    preferred: env.PRINT_MANAGER_PREFERRED || undefined,
    maxBody: 8 * 1024 * 1024, maxCommands: 2500, maxPending: 12, maxPerPrinter: 4, maxRequests: 24,
    shutdownMs: 15000, discoveryTtlMs: 3000, jobHistory: 500
  }
}
