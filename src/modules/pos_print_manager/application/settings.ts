import { PrinterProfile, PrintError, ProfileKey, Provenance, Protocol } from '../domain/types'
import { parseProfilePatch } from '../domain/profile-schema'
import { validateRequest } from '../domain/validation'
import { ConfigStore, LocalConfig, Role, ROLES } from '../infrastructure/config-store'
import { testTicket } from '../domain/test-ticket'
import type { PrintManager } from './manager'

/** Settings exposed to the admin screen; changing them writes config.json (workstation level). */
export const EDITABLE_PROFILE_KEYS: readonly ProfileKey[] = ['widthDots', 'codePage', 'cut', 'cutFeed', 'autoCut', 'drawer', 'raster', 'qr', 'kanjiOff', 'dither', 'threshold']

export interface PrinterDeviceView {
  name: string
  alias?: string
  transport: string
  description: string
  protocol: Protocol
  model?: string
  state: string
  reasons: string[]
  pendingJobs?: number
  isSystemDefault: boolean
  isConfiguredDefault: boolean
  eligible: boolean
  listed: boolean
  roles: Role[]
  profile: PrinterProfile
  provenance: Array<{ key: ProfileKey; source: Provenance }>
  /** Keys overridden in config.json (can be reset to the detected value). */
  configuredKeys: ProfileKey[]
}

export interface PrinterOverview {
  available: boolean
  port?: number
  defaultPrinter?: string
  /** Name that legacy clients use (first of GET /printers). */
  effectivePrinter?: string
  roles: Array<{ role: Role; printer: string }>
  devices: PrinterDeviceView[]
  driverErrors: string[]
  message?: string
}

export interface PrinterSettingsInput { name: string; alias?: string | null; profile?: Record<string, unknown> | null; resetKeys?: string[] | null }
export interface TestPrintResult { success: boolean; code?: string; message: string; uncertain: boolean; jobId?: string }

interface RawDetail {
  name: string; alias?: string; transport: string; description: string; protocol: Protocol; model?: string; isDefault: boolean
  isConfiguredDefault: boolean; roles: Role[]; eligible: boolean; listed: boolean; state: string; reasons: string[]; pendingJobs?: number
  profile: PrinterProfile; provenance: Partial<Record<ProfileKey, Provenance>>
}

const reject = (code: string, message: string): never => { throw new PrintError(400, code, message) }

/** Roles that some document actually consumes (sale receipt, kitchen order); config.json accepts more for compatibility. */
export const WIRED_ROLES: readonly Role[] = ['receipt', 'kitchen']

export class PrinterSettingsService {
  constructor(private readonly manager: PrintManager, private readonly store: ConfigStore, private readonly port?: number) {}

  async overview(): Promise<PrinterOverview> {
    const [details, names, health] = await Promise.all([this.manager.details() as Promise<RawDetail[]>, this.manager.list(), this.manager.health()])
    const config = this.store.get()
    return {
      available: true,
      port: this.port,
      defaultPrinter: config.defaultPrinter,
      effectivePrinter: names[0],
      roles: (Object.entries(config.roles) as Array<[Role, string]>).map(([role, printer]) => ({ role, printer })),
      devices: details.map(d => this.view(d)),
      driverErrors: (health.driverErrors as string[] | undefined) ?? []
    }
  }

  private view(d: RawDetail): PrinterDeviceView {
    const configured = this.store.get().devices[d.name]?.profile ?? {}
    return {
      name: d.name, alias: d.alias, transport: d.transport, description: d.description, protocol: d.protocol, model: d.model,
      state: d.state, reasons: d.reasons, pendingJobs: d.pendingJobs, isSystemDefault: d.isDefault, isConfiguredDefault: d.isConfiguredDefault,
      eligible: d.eligible, listed: d.listed, roles: d.roles, profile: d.profile,
      provenance: (Object.entries(d.provenance) as Array<[ProfileKey, Provenance]>).map(([key, source]) => ({ key, source })),
      configuredKeys: (Object.keys(configured) as ProfileKey[]).filter(k => EDITABLE_PROFILE_KEYS.includes(k))
    }
  }

  private async device(name: string): Promise<PrinterDeviceView> {
    const found = (await this.overview()).devices.find(d => d.name === name)
    return found ?? reject('PRINTER_NOT_FOUND', 'La impresora no está conectada o no existe')
  }

  /** Partial update: profile keys are merged, `resetKeys` go back to the detected value, alias '' removes it. */
  async save(input: PrinterSettingsInput): Promise<PrinterDeviceView> {
    await this.device(input.name)
    const patch = input.profile ? parseProfilePatch(Object.fromEntries(Object.entries(input.profile).filter(([, v]) => v !== null && v !== undefined))) : {}
    for (const key of Object.keys(patch)) if (!EDITABLE_PROFILE_KEYS.includes(key as ProfileKey) && key !== 'codePageId') reject('INVALID_CONFIG', `No editable: ${key}`)
    const resetKeys = input.resetKeys ?? []
    for (const key of resetKeys) if (!EDITABLE_PROFILE_KEYS.includes(key as ProfileKey)) reject('INVALID_CONFIG', `No editable: ${key}`)
    await this.store.update(config => {
      const current = config.devices[input.name] ?? {}
      const profile: Record<string, unknown> = { ...current.profile, ...patch }
      for (const key of resetKeys) { delete profile[key]; if (key === 'codePage') delete profile.codePageId }
      const next = { ...current, profile: Object.keys(profile).length ? profile : undefined }
      if (input.alias !== undefined) next.alias = input.alias?.trim() ? input.alias.trim() : undefined
      if (!next.alias && !next.profile && !next.protocol) delete config.devices[input.name]
      else config.devices[input.name] = JSON.parse(JSON.stringify(next))
      return config
    })
    return this.device(input.name)
  }

  async reset(name: string): Promise<PrinterOverview> {
    await this.store.update(config => { delete config.devices[name]; return config })
    return this.overview()
  }

  /** null clears the choice (automatic ordering). The printer must be connected and ESC/POS-compatible. */
  async setDefault(name: string | null): Promise<PrinterOverview> {
    if (name) { const d = await this.device(name); if (!d.eligible) reject('PRINTER_NOT_ELIGIBLE', 'Esta impresora no es compatible con tickets ESC/POS') }
    const virtual = await this.defaultOnlyPrinters()
    // Checked inside the serialized update: a concurrent assignRole cannot slip past it.
    await this.store.update(config => this.checkVirtualRoles(this.withDefault(config, name), virtual))
    return this.overview()
  }

  private withDefault(config: LocalConfig, name: string | null): LocalConfig {
    if (name) config.defaultPrinter = name; else delete config.defaultPrinter
    return config
  }

  /** Assigning is limited to wired roles; any schema role (e.g. inherited from an older config.json) can be cleared. */
  async assignRole(role: string, name: string | null): Promise<PrinterOverview> {
    if (!(ROLES as readonly string[]).includes(role) || (name && !(WIRED_ROLES as readonly string[]).includes(role))) reject('INVALID_ROLE', 'Rol de impresión desconocido')
    if (name) { const d = await this.device(name); if (!d.eligible) reject('PRINTER_NOT_ELIGIBLE', 'Esta impresora no es compatible con tickets ESC/POS') }
    const virtual = await this.defaultOnlyPrinters()
    await this.store.update(config => {
      if (!name) { delete config.roles[role as Role]; return config }
      config.roles[role as Role] = name
      return this.checkVirtualRoles(config, virtual)
    })
    return this.overview()
  }

  /** Virtual printers listed only while they are the configured default (not via PRINT_MANAGER_PREFERRED). */
  private async defaultOnlyPrinters(): Promise<Set<string>> {
    const details = await this.manager.details() as RawDetail[]
    return new Set(details.filter(d => d.transport === 'virtual' && !(d.listed && !d.isConfiguredDefault)).map(d => d.name))
  }

  /** A wired role on such a printer requires it to be the resulting default; otherwise every document of the role would fail. */
  private checkVirtualRoles(config: LocalConfig, virtual: Set<string>): LocalConfig {
    for (const role of WIRED_ROLES) {
      const printer = config.roles[role]
      if (printer && virtual.has(printer) && config.defaultPrinter !== printer) reject('PRINTER_ROLE_VIRTUAL', 'La impresora virtual solo puede tener un rol mientras sea la predeterminada')
    }
    return config
  }

  async testPrint(name: string): Promise<TestPrintResult> {
    try {
      const r = await this.manager.submit(validateRequest(testTicket(name), 2500))
      return { success: true, message: 'Prueba enviada a la impresora', uncertain: false, jobId: r.jobId }
    } catch (e) {
      const err = e instanceof PrintError ? e : new PrintError(500, 'PRINT_FAILED', 'Print failed')
      return { success: false, code: err.code, message: err.message, uncertain: err.uncertain }
    }
  }

  async refresh(): Promise<PrinterOverview> {
    this.manager.refresh()
    return this.overview()
  }
}
