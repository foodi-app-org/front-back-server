import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'

import { ModelEntry } from '../domain/model-profiles'
import { parseProfilePatch, parseProtocol } from '../domain/profile-schema'
import {
 Logger, PrinterProfile, PrintError, Protocol
} from '../domain/types'
import { object, string } from '../domain/validation'

export const CONFIG_VERSION = 1
export const ROLES = ['receipt', 'kitchen', 'bar', 'dispatch', 'cash-close', 'refund'] as const
export type Role = typeof ROLES[number]

export interface DeviceConfig { alias?: string; protocol?: Protocol; profile?: Partial<PrinterProfile> }
/** Physical configuration of this workstation. Ticket preferences per store live in StoreSettings. */
export interface LocalConfig {
  version: number
  defaultPrinter?: string
  roles: Partial<Record<Role, string>>
  devices: Record<string, DeviceConfig>
  models: ModelEntry[]
  /** Printers the user hid from the list (e.g. network copies of a shared printer). They are not deleted from the OS. */
  hidden?: string[]
}
export const emptyConfig = (): LocalConfig => ({ version: CONFIG_VERSION, roles: {}, devices: {}, models: [] })

const name = (v: unknown, field: string): string => {
  const s = string(v, field, 256)

  if (!s.trim() || /[\x00-\x1f\x7f]/.test(s) || ['__proto__', 'constructor', 'prototype'].includes(s)) throw Error(`Invalid ${field}`)

  return s
}

/** Strict schema; throws on any invalid field. Version 0 (no `version`) is migrated to 1. */
export function parseConfig(raw: unknown): LocalConfig {
  const r = object(raw)
  const version = r.version === undefined ? 0 : r.version

  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) throw Error('Invalid version')
  if (version > CONFIG_VERSION) throw new PrintError(409, 'CONFIG_NEWER', `Config version ${version} is newer than supported ${CONFIG_VERSION}`)
  const out = emptyConfig()

  out.devices = Object.create(null) as Record<string, DeviceConfig>
  if (r.defaultPrinter != null) out.defaultPrinter = name(r.defaultPrinter, 'defaultPrinter')
  for (const [role, printer] of Object.entries(r.roles == null ? {} : object(r.roles))) {
    if (!(ROLES as readonly string[]).includes(role)) throw Error(`Unknown role: ${role}`)
    out.roles[role as Role] = name(printer, `roles.${role}`)
  }
  const devices = Object.entries(r.devices == null ? {} : object(r.devices))

  if (devices.length > 64) throw Error('Too many devices')
  for (const [device, value] of devices) {
    name(device, 'device name')
    if (out.devices[device]) throw Error('Duplicate device')
    const d = object(value), entry: DeviceConfig = {}

    for (const key of Object.keys(d)) if (!['alias', 'protocol', 'profile'].includes(key)) throw Error(`Unknown device key: ${key}`)
    if (d.alias != null) entry.alias = name(d.alias, 'alias')
    if (d.protocol != null) entry.protocol = parseProtocol(d.protocol)
    if (d.profile != null) entry.profile = parseProfilePatch(d.profile)
    out.devices[device] = entry
  }
  if (r.hidden != null) {
    if (!Array.isArray(r.hidden) || r.hidden.length > 64) throw Error('Invalid hidden')
    out.hidden = [...new Set(r.hidden.map((h, i) => name(h, `hidden[${i}]`)))]
  }
  const models = r.models == null ? [] : r.models

  if (!Array.isArray(models) || models.length > 64) throw Error('Invalid models')
  out.models = models.map((m, i) => {
    const o = object(m)
    // User models are literal keywords ("tm-t20|caja 1"), never regular expressions: no ReDoS on the discovery path.
    const match = string(o.match, `models[${i}].match`, 300)
    const keywords = match.split('|').map(k => k.trim())

    if (!keywords.length || keywords.some(k => !k || k.length > 80 || /[\x00-\x1f\x7f]/.test(k))) throw Error(`Invalid models[${i}].match`)

    return { id: name(o.id, `models[${i}].id`), match, protocol: o.protocol == null ? 'escpos' : parseProtocol(o.protocol), source: 'documented' as const, literal: true, profile: o.profile == null ? undefined : parseProfilePatch(o.profile) }
  })

  return out
}

/**
 * JSON file repository: atomic writes (temp + rename), serialized updates, corrupt-file quarantine.
 * Cross-process writers are last-writer-wins (a single backend runs per workstation).
 */
export class ConfigStore {
  private current: LocalConfig = emptyConfig()

  private writes: Promise<unknown> = Promise.resolve()

  private readOnly = false

  private readonly listeners = new Set<(c: LocalConfig) => void>()

  constructor(readonly file: string, private readonly logger: Logger) {}

  async load(): Promise<LocalConfig> {
    let text: string

    try { text = await fs.readFile(this.file, 'utf8') } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') { this.current = emptyConfig()

 return this.current }
      throw e
    }
    try {
      this.current = parseConfig(JSON.parse(text))
    } catch (e) {
      if (e instanceof PrintError && e.code === 'CONFIG_NEWER') {
        this.readOnly = true
        this.logger.warn('[print-manager] config.json written by a newer version; using defaults in read-only mode')
      } else {
        const quarantine = `${this.file}.corrupt-${Date.now()}`

        await fs.rename(this.file, quarantine).catch(() => undefined)
        this.logger.warn(`[print-manager] Invalid config.json moved to ${quarantine}; using defaults`)
      }
      this.current = emptyConfig()
    }

    return this.current
  }

  get(): LocalConfig { return this.current }

  onChange(listener: (c: LocalConfig) => void): () => void { this.listeners.add(listener)

 return () => this.listeners.delete(listener) }

  /** Serialized read-modify-write; the mutator result is validated before it is persisted. */
  update(mutator: (c: LocalConfig) => unknown): Promise<LocalConfig> {
    const run = async (): Promise<LocalConfig> => {
      if (this.readOnly) throw new PrintError(409, 'CONFIG_READONLY', 'config.json belongs to a newer version')
      let next: LocalConfig
      // Domain rules checked by the mutator (on the config about to be written) keep their code.
      let mutated: unknown

      try { mutated = mutator(JSON.parse(JSON.stringify(this.current)) as LocalConfig) } catch (e) {
        if (e instanceof PrintError) throw e
        throw new PrintError(400, 'INVALID_CONFIG', e instanceof Error ? e.message : 'Invalid configuration')
      }
      try { next = parseConfig(mutated) } catch (e) {
        if (e instanceof PrintError && e.code.startsWith('CONFIG_')) throw e
        throw new PrintError(400, 'INVALID_CONFIG', e instanceof Error ? e.message : 'Invalid configuration')
      }
      await fs.mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
      const tmp = join(dirname(this.file), `.config-${randomUUID()}.tmp`)

      try {
        // fsync before rename: a power cut must leave either the old or the new file, never an empty one.
        const fh = await fs.open(tmp, 'wx', 0o600)

        try { await fh.writeFile(`${JSON.stringify(next, null, 2)}\n`); await fh.sync() } finally { await fh.close() }
        await fs.rename(tmp, this.file)
      } catch (e) {
        await fs.unlink(tmp).catch(() => undefined)
        throw e
      }
      this.current = next
      for (const listener of this.listeners) listener(next)

      return next
    }
    const result = this.writes.then(run, run)

    this.writes = result.catch(() => undefined)

    return result
  }
}
