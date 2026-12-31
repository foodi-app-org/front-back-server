import { createHash,randomUUID } from 'node:crypto'

import { printableProtocol } from '../domain/model-profiles'
import {
 Device, Driver, Logger, PrintError, PrintRequest
} from '../domain/types'
import type { ConfigStore, LocalConfig } from '../infrastructure/config-store'
import { emptyConfig } from '../infrastructure/config-store'
import { encoders } from '../infrastructure/encoder'
import { ManagerConfig } from '../main/config'
import { JobRecord, JobRegistry } from './jobs'
import { resolveProfile } from './profiles'

export interface Result { ok: true; jobId: string; state: 'accepted' | 'simulated'; reference?: string }
interface Entry { device: Device; driver: Driver }
interface Discovery { byName: Map<string, Entry>; aliases: Map<string, string>; conflicts: string[]; driverErrors: string[] }

const REFRESH_MIN_INTERVAL_MS = 2000
const native = (d: Device): boolean => d.transport === 'cups' || d.transport === 'windows'

export class PrintManager {
  private readonly queues = new Map<string, Promise<unknown>>()

  private readonly counts = new Map<string, number>()

  private readonly ids = new Map<string, { hash: string; result: Promise<Result>; expires: number }>()

  private pending = 0

  private stopping = false

  private discovery?: { task: Promise<Discovery>; generation: number }

  private cache?: { value: Discovery; expires: number }

  private generation = 0

  private lastRefresh = 0

  readonly jobs: JobRegistry

  constructor(private readonly drivers: Driver[], private readonly config: ManagerConfig, private readonly logger: Logger, private readonly store?: ConfigStore) {
    this.jobs = new JobRegistry(config.jobHistory)
    store?.onChange(() => this.invalidate())
  }

  private local(): LocalConfig { return this.store?.get() ?? emptyConfig() }

  /** Drop cached discovery (config change, explicit refresh). */
  invalidate(): void { this.cache = undefined; this.generation++ }

  /** User-triggered rediscovery, throttled: concurrent/repeated refreshes reuse the cache or the in-flight query. */
  refresh(): void {
    const now = Date.now()

    if (now - this.lastRefresh < REFRESH_MIN_INTERVAL_MS) return
    this.lastRefresh = now
    this.invalidate()
  }

  /** Cached (TTL) and de-duplicated: concurrent callers share one OS query. */
  async devices(): Promise<Discovery> {
    if (this.cache && this.cache.expires > Date.now()) return this.cache.value
    // An in-flight query started before invalidate() may carry stale config: only reuse the current generation.
    if (this.discovery && this.discovery.generation === this.generation) return this.discovery.task
    const generation = this.generation
    const task = this.discover().then(value => {
      if (generation === this.generation) this.cache = { value, expires: Date.now() + this.config.discoveryTtlMs }

      return value
    })
    const entry = { task, generation }

    this.discovery = entry
    try { return await task } finally { if (this.discovery === entry) this.discovery = undefined }
  }

  private async discover(): Promise<Discovery> {
    const local = this.local()
    const out: Discovery = { byName: new Map(), aliases: new Map(), conflicts: [], driverErrors: [] }
    const responses = await Promise.allSettled(this.drivers.map(d => d.list()))
    let failures = 0

    responses.forEach((r, i) => {
      const driver = this.drivers[i]

      if (r.status === 'rejected') {
        failures++
        const code = r.reason instanceof PrintError ? r.reason.code : 'DISCOVERY_ERROR'

        out.driverErrors.push(`${driver.name}:${code}`)
        this.logger.warn(`[print-manager] discovery driver ${driver.name} failed: ${code}`)

        return
      }
      for (const raw of r.value) {
        if (out.byName.has(raw.name)) {
          // Keep the first; one bad name must not take discovery down.
          out.conflicts.push(raw.name)
          this.logger.warn(`[print-manager] duplicate printer name ignored (${driver.name})`)
          continue
        }
        const conf = local.devices[raw.name]
        const resolved = resolveProfile(raw, {
          configured: conf?.profile, envDevice: this.config.envProfiles[raw.name], envGlobal: this.config.envGlobal,
          protocol: conf?.protocol ?? (raw.transport === 'tcp' || raw.transport === 'virtual' ? raw.protocol : undefined), models: local.models
        })
        const device: Device = { ...raw, profile: resolved.profile, provenance: resolved.provenance, protocol: resolved.protocol, model: resolved.model }

        out.byName.set(raw.name, { device, driver })
        for (const alias of [...(raw.aliases ?? []), ...(conf?.alias ? [conf.alias] : [])]) if (!out.aliases.has(alias)) out.aliases.set(alias, raw.name)
      }
    })
    if (failures && failures === this.drivers.length) throw new PrintError(503, 'DISCOVERY_FAILED', 'Printer discovery failed')

    return out
  }

  private eligible(device: Device): boolean {
    if (!printableProtocol(device.protocol ?? 'unknown')) return false
    if (!native(device)) return true

    return this.config.queues.length ? this.config.queues.includes(device.name) : this.config.discoverAll || this.config.autoDiscover
  }

  /** The virtual printer is only listed when it is the explicit default; it never replaces a physical one. */
  private listed(device: Device): boolean {
    if (this.local().hidden?.includes(device.name)) return false
    if (device.transport !== 'virtual') return this.eligible(device)

    return device.name === this.local().defaultPrinter || device.name === this.config.preferred
  }

  private rank(device: Device): number[] {
    const local = this.local()

    return [
      device.name === local.defaultPrinter ? 0 : 1,
      device.name === this.config.preferred ? 0 : 1,
      device.transport === 'virtual' ? 1 : 0,
      // Known-unavailable queues (paused/offline per OS) go last; an explicit default still wins.
      device.state === 'stopped' || device.state === 'offline' ? 1 : 0,
      device.protocol === 'escpos' ? 0 : 1,
      device.isDefault ? 0 : 1
    ]
  }

  /** Legacy contract: string[]; index 0 is what esc-pos-printer clients use. */
  async list(): Promise<string[]> {
    const { byName, aliases } = await this.devices()

    return [...byName.values()].map(e => e.device).filter(d => this.listed(d)).sort((a, b) => {
      const ra = this.rank(a), rb = this.rank(b)

      for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i]

      return a.name.localeCompare(b.name)
    }).flatMap(d => [d.name]).concat(this.listedAliases(byName, aliases))
  }

  /** Windows share names the legacy server published, appended after real names so index 0 is unchanged. */
  private listedAliases(byName: Map<string, Entry>, aliases: Map<string, string>): string[] {
    const out: string[] = []

    for (const { device } of byName.values()) {
      if (!this.listed(device)) continue
      // Only publish an alias that resolves back to this same listed device.
      for (const alias of device.aliases ?? []) if (!byName.has(alias) && aliases.get(alias) === device.name && !out.includes(alias)) out.push(alias)
    }

    return out
  }

  private driverOf(device: Device): Driver | undefined { return this.drivers.find(d => (device.transport === 'cups' && d.name === 'cups') || (device.transport === 'windows' && d.name === 'windows')) }

  async details(): Promise<unknown> {
    const d = await this.devices(), local = this.local()
    const roles = Object.entries(local.roles)

    return [...d.byName.values()].map(({ device }) => ({
      name: device.name, alias: local.devices[device.name]?.alias, aliases: device.aliases ?? [], transport: device.transport,
      description: device.description ?? '', protocol: device.protocol, model: device.model, isDefault: device.isDefault ?? false,
      isConfiguredDefault: device.name === local.defaultPrinter, roles: roles.filter(([, n]) => n === device.name).map(([r]) => r),
      eligible: this.eligible(device), listed: this.listed(device), state: device.state ?? 'unknown', reasons: device.reasons ?? [],
      stateReason: device.stateReason, pendingJobs: device.pendingJobs, removable: !!(this.driverOf(device)?.removePrinter) && device.transient !== true, transient: device.transient === true, hidden: local.hidden?.includes(device.name) === true, profile: device.profile, provenance: device.provenance ?? {}
    }))
  }

  async health(): Promise<Record<string, unknown>> {
    let devices = 0, driverErrors: string[] = [], conflicts: string[] = []

    try { const d = await this.devices()

 devices = d.byName.size; driverErrors = d.driverErrors; conflicts = d.conflicts } catch (e) { driverErrors = [e instanceof PrintError ? e.code : 'DISCOVERY_ERROR'] }
    const m = this.jobs.metrics, done = m.accepted + m.simulated + m.failed + m.unknown

    return {
      inFlight: this.pending, queues: Object.fromEntries(this.counts), devices, driverErrors, conflicts,
      jobs: { ...m, latencyMsAvg: done ? Math.round(m.latencyMsTotal / done) : 0 },
      memoryRss: process.memoryUsage().rss
    }
  }

  async resolve(name: string): Promise<Entry | undefined> {
    const d = await this.devices()

    return d.byName.get(name) ?? d.byName.get(d.aliases.get(name) ?? '')
  }

  /** Deletes the printer from the operating system. Only spooler-backed printers (CUPS / Windows) support it. */
  async removePrinter(name: string): Promise<void> {
    const found = await this.resolve(name)

    if (!found) throw new PrintError(404, 'PRINTER_NOT_FOUND', 'Impresora no encontrada')
    if (found.device.transient) throw new PrintError(422, 'PRINTER_REMOVE_TRANSIENT', 'Es una copia de otra impresora compartida que el sistema detectó por red; no es una cola instalada. Desactiva «Compartir impresoras» o elimina la impresora original.')
    if (!found.driver.removePrinter) throw new PrintError(422, 'PRINTER_REMOVE_UNSUPPORTED', 'Esta impresora no está instalada en el sistema, no hay nada que eliminar')
    try { await found.driver.removePrinter(found.device) } finally { this.invalidate() }
  }

  /** Cancels the unfinished jobs of a printer's OS queue. Only spooler-backed printers (CUPS / Windows) support it. */
  async clearQueue(name: string): Promise<void> {
    const found = await this.resolve(name)

    if (!found) throw new PrintError(404, 'PRINTER_NOT_FOUND', 'Impresora no encontrada')
    if (!found.driver.clearQueue) throw new PrintError(422, 'QUEUE_CLEAR_UNSUPPORTED', 'Esta impresora no tiene una cola del sistema que limpiar')
    try { await found.driver.clearQueue(found.device) } finally { this.invalidate() }
  }

  /** Requests admitted before stop() but still resolving their printer; stop() waits for them too. */
  private readonly admitting = new Set<Promise<unknown>>()

  submit(request: PrintRequest, idempotencyKey?: string): Promise<Result> {
    if (this.stopping) return Promise.reject(new PrintError(503, 'STOPPING', 'Print manager is stopping'))
    const admitted = this.admit(request, idempotencyKey)

    this.admitting.add(admitted)
    void admitted.then(() => this.admitting.delete(admitted), () => this.admitting.delete(admitted))

    return admitted
  }

  private async admit(request: PrintRequest, idempotencyKey?: string): Promise<Result> {
    // Queue by the physical device: an alias and the real name must share one FIFO and one per-printer limit.
    const key = (await this.resolve(request.printer).catch(() => undefined))?.device.name ?? request.printer
    // From here to the reservation there is no await: idempotency check and reservation are atomic.
    const hash = createHash('sha256').update(JSON.stringify({ printer: request.printer, payload: request.payload, textSpecial: request.textSpecial })).digest('hex')
    const now = Date.now()

    for (const [key, v] of this.ids) if (v.expires <= now) this.ids.delete(key)
    if (idempotencyKey) {
      const old = this.ids.get(idempotencyKey)

      if (old) { if (old.hash !== hash) throw new PrintError(409, 'IDEMPOTENCY_CONFLICT', 'Key reused for a different job')

 return old.result }
      if (this.ids.size >= 256) throw new PrintError(429, 'IDEMPOTENCY_LIMIT', 'Too many idempotency entries')
    }
    // Capacity is reserved before discovery/encoding (backpressure), per printer (bulkhead) and global.
    if (this.pending >= this.config.maxPending || (this.counts.get(key) ?? 0) >= this.config.maxPerPrinter) throw new PrintError(429, 'QUEUE_FULL', 'Print queue is full')
    this.pending++
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1)
    const jobId = randomUUID()

    this.jobs.create(jobId, request.printer, request.payload.length, idempotencyKey)
    const previous = this.queues.get(key) ?? Promise.resolve()
    const job = previous.catch(() => undefined).then(() => this.execute(jobId, request))
    const release = (certainFailure: boolean): void => {
      this.pending--
      const n = (this.counts.get(key) ?? 1) - 1

      if (n) this.counts.set(key, n); else this.counts.delete(key)
      if (this.queues.get(key) === tracked) this.queues.delete(key)
      if (!idempotencyKey) return
      const entry = this.ids.get(idempotencyKey)

      if (entry?.result !== tracked) return
      // A certain failure printed nothing: the same key may retry. Success and uncertain outcomes are remembered.
      if (certainFailure) this.ids.delete(idempotencyKey); else entry.expires = Date.now() + 5 * 60 * 1000
    }
    const tracked: Promise<Result> = job.then(r => { release(false)

 return r }, (e: unknown) => { release(!(e instanceof PrintError && e.uncertain)); throw e })

    this.queues.set(key, tracked)
    if (idempotencyKey) this.ids.set(idempotencyKey, { hash, result: tracked, expires: Infinity })

    return tracked
  }

  private async execute(jobId: string, request: PrintRequest): Promise<Result> {
    let record: JobRecord | undefined

    try {
      const found = await this.resolve(request.printer)

      if (!found || !this.eligible(found.device)) {
        if (found && !printableProtocol(found.device.protocol ?? 'unknown')) throw new PrintError(422, 'PROTOCOL_UNSUPPORTED', `Printer protocol ${found.device.protocol} is not ESC/POS`)
        throw new PrintError(404, 'PRINTER_NOT_FOUND', 'Printer not found or not enabled')
      }
      let { device, driver } = found

      // A paused OS queue is resumed automatically (once). If the OS refuses or the queue stays paused, the manual instructions apply.
      if (device.state === 'stopped' && driver.resumeQueue) {
        try {
          await driver.resumeQueue(device)
          this.logger.info(JSON.stringify({ event: 'print.queue-resumed', printer: device.name }))
        } catch { this.logger.warn(`[print-manager] could not resume queue of ${device.name}`) }
        this.invalidate()
        const refreshed = await this.resolve(request.printer)

        if (refreshed) ({ device, driver } = refreshed)
      }
      if (device.state === 'stopped') throw new PrintError(503, 'PRINTER_STOPPED', 'La cola está en pausa. Abre Impresoras y escáneres en el equipo donde está instalada la impresora. Revisa los trabajos pendientes antes de reanudar la cola y volver a imprimir.')
      const encoder = encoders[device.protocol ?? 'unknown']

      if (!encoder) throw new PrintError(422, 'PROTOCOL_UNSUPPORTED', 'No encoder for this printer protocol')
      this.jobs.transition(jobId, 'ENCODING', { transport: device.transport })
      const t0 = Date.now()
      const bytes = await encoder.encode(request, device.profile)
      const encodeMs = Date.now() - t0

      this.jobs.transition(jobId, 'SENDING', { bytes: bytes.length, encodeMs })
      const t1 = Date.now()
      const result = await driver.submit(device, bytes, jobId)

      record = this.jobs.transition(jobId, result.state === 'simulated' ? 'SIMULATED' : 'ACCEPTED', { sendMs: Date.now() - t1, reference: result.reference })

      return { ok: true, jobId, ...result }
    } catch (error) {
      const e = error instanceof PrintError ? error : new PrintError(500, 'PRINT_FAILED', 'Print failed')
      const current = this.jobs.get(jobId)

      if (current && current.state !== 'FAILED' && current.state !== 'UNKNOWN') record = this.jobs.transition(jobId, e.uncertain && current.state === 'SENDING' ? 'UNKNOWN' : 'FAILED', { error: e.code })
      throw e
    } finally {
      const j = record ?? this.jobs.get(jobId)

      if (j) this.logger.info(JSON.stringify({ event: 'print.job', jobId, printer: j.printer, transport: j.transport, state: j.state, commands: j.commands, bytes: j.bytes, encodeMs: j.encodeMs, sendMs: j.sendMs, error: j.error }))
    }
  }

  get inFlight(): number { return this.pending }

  async stop(): Promise<PromiseSettledResult<unknown>[]> {
    this.stopping = true
    await Promise.allSettled([...this.admitting])

    return Promise.allSettled([...this.queues.values()])
  }
}
