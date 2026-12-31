import {
 mkdir, readdir, stat, unlink, writeFile
} from 'node:fs/promises'
import { createConnection } from 'node:net'
import { join } from 'node:path'

import {
 defaultProfile, Device, Driver, PrinterProfile, PrintError, SubmitResult
} from '../domain/types'
import {
 cupsDevice, parseCupsDefault, parseCupsNames, parseLpoptions
} from './discovery'
import { run } from './process'

/** "No destinations added." in CUPS locales (en, es, pt, fr, de, it); scheduler errors do not match. */
export const NO_DESTINATIONS = /no (?:destinations|printers) added|no (?:se han a[ñn]adido|hay) destinos|nenhum destino|aucune destination|keine ziele|nessuna destinazione|^$/i

export class CupsDriver implements Driver {
  readonly name = 'cups'

  constructor(private readonly profile: PrinterProfile = defaultProfile, private readonly runner = run) {}

  async list(): Promise<Device[]> {
    // lpstat exits 1 with a (possibly localized) "no destinations" message; any other exit 1 (scheduler down) is an error.
    const names = parseCupsNames(await this.runner('/usr/bin/lpstat', ['-e'], undefined, 12000, NO_DESTINATIONS))

    if (!names.length) return []
    const [defaultOutput, jobsOutput] = await Promise.all([
      this.runner('/usr/bin/lpstat', ['-d']).catch(() => ''),
      this.runner('/usr/bin/lpstat', ['-W', 'not-completed', '-o'], undefined, 3000).catch(() => null)
    ])
    const defaultName = parseCupsDefault(defaultOutput)
    const jobs = new Map(names.map(name => [name, 0]))

    for (const line of jobsOutput?.split('\n') ?? []) {
      const name = /^\s*(\S+)-\d+\s/.exec(line)?.[1]

      if (name && jobs.has(name)) jobs.set(name, (jobs.get(name) ?? 0) + 1)
    }

    return Promise.all(names.map(async name => ({
      ...cupsDevice(name, parseLpoptions(await this.runner('/usr/bin/lpoptions', ['-p', name]).catch(() => '')), this.profile, defaultName),
      pendingJobs: jobsOutput === null ? undefined : jobs.get(name)
    })))
  }

  async submit(device: Device, data: Buffer, jobId: string): Promise<SubmitResult> {
    // Arguments are passed as an array (no shell); the job title is a UUID, the queue name comes from discovery.
    const out = await this.runner('/usr/bin/lp', ['-d', device.target, '-o', 'raw', '-t', `POS-${jobId}`, '--', '-'], data)

    return { state: 'accepted', reference: out.trim().slice(0, 256) }
  }

  /** `cancel -a` removes all jobs of the queue (also when it is paused). It does not accept `--`, so a name that looks like an option is refused. */
  async clearQueue(device: Device): Promise<void> {
    if (device.target.startsWith('-')) throw new PrintError(422, 'QUEUE_CLEAR_UNSUPPORTED', 'Nombre de cola no válido')
    await this.runner('/usr/bin/cancel', ['-a', device.target])
  }

  /** `lpadmin -x` deletes the queue and its jobs; it may need administrator rights (the OS error is reported as DRIVER_FAILED). */
  async removePrinter(device: Device): Promise<void> {
    if (device.target.startsWith('-')) throw new PrintError(422, 'PRINTER_REMOVE_UNSUPPORTED', 'Nombre de cola no válido')
    await this.runner('/usr/sbin/lpadmin', ['-x', device.target])
  }

  /** `cupsenable` resumes a paused queue; same option-like name guard as clearQueue. */
  async resumeQueue(device: Device): Promise<void> {
    if (device.target.startsWith('-')) throw new PrintError(422, 'QUEUE_RESUME_UNSUPPORTED', 'Nombre de cola no válido')
    await this.runner('/usr/sbin/cupsenable', [device.target])
  }
}

export class TcpDriver implements Driver {
  readonly name = 'tcp'

  constructor(private readonly devices: Device[], private readonly timeout = 10000) {}

  async list(): Promise<Device[]> { return this.devices.map(d => ({ ...d, state: 'unknown' as const })) }

  async submit(device: Device, data: Buffer): Promise<SubmitResult> {
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection({ host: device.target, port: device.port ?? 9100 })
      let finished = false, connected = false
      const done = (e?: Error): void => { if (finished) return; finished = true; clearTimeout(timer); socket.destroy(); if (e) reject(e); else resolve() }
      // Before connect nothing was sent (certain failure); after connect bytes may have reached the printer.
      const timer = setTimeout(() => done(connected
        ? new PrintError(504, 'TCP_TIMEOUT', 'TCP print timed out after connecting; delivery is uncertain', true)
        : new PrintError(504, 'TCP_CONNECT_TIMEOUT', 'TCP printer did not answer')), this.timeout)

      socket.on('error', () => done(connected
        ? new PrintError(502, 'TCP_WRITE_FAILED', 'TCP connection failed while sending; delivery is uncertain', true)
        : new PrintError(502, 'TCP_FAILED', 'TCP printer connection failed')))
      socket.on('close', () => { if (!finished) done(new PrintError(502, 'TCP_CLOSED', 'TCP connection closed before write completed; delivery is uncertain', connected)) })
      // Node invokes the end() callback with the write error (e.g. EPIPE/ECONNRESET) before 'error': never treat it as success.
      socket.once('connect', () => {
        connected = true
        socket.end(data, (err?: Error | null) => done(err ? new PrintError(502, 'TCP_WRITE_FAILED', 'TCP connection failed while sending; delivery is uncertain', true) : undefined))
      })
    })

    return { state: 'accepted' }
  }
}

export type VirtualFault = 'none' | 'offline' | 'paper-out' | 'partial' | 'timeout'

/** Development/QA printer: writes ESC/POS bytes to disk. Never a production fallback. */
export class VirtualDriver implements Driver {
  readonly name = 'virtual'

  constructor(
    private readonly directory: string,
    private readonly profile: PrinterProfile = defaultProfile,
    private readonly options: { retentionMs: number; maxFiles: number; fault?: VirtualFault; deviceName?: string } = { retentionMs: 24 * 3600 * 1000, maxFiles: 200 }
  ) {}

  async list(): Promise<Device[]> {
    const fault = this.options.fault ?? 'none'

    return [{
      name: this.options.deviceName ?? 'Virtual Receipt Printer', target: 'virtual', transport: 'virtual', protocol: 'escpos', profile: this.profile,
      description: 'Virtual ESC/POS printer (files)',
      state: fault === 'offline' ? 'offline' : 'ready', reasons: fault === 'paper-out' ? ['paper-out'] : fault === 'offline' ? ['offline'] : []
    }]
  }

  async submit(_device: Device, data: Buffer, jobId: string): Promise<SubmitResult> {
    const fault = this.options.fault ?? 'none'

    if (fault === 'offline') throw new PrintError(503, 'PRINTER_OFFLINE', 'Virtual printer simulated offline')
    if (fault === 'paper-out') throw new PrintError(503, 'PAPER_OUT', 'Virtual printer simulated paper out')
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    await this.cleanup()
    if (fault === 'partial') {
      await writeFile(join(this.directory, `${jobId}.bin`), data.subarray(0, Math.floor(data.length / 2)), { flag: 'wx', mode: 0o600 })
      throw new PrintError(502, 'PARTIAL_WRITE', 'Virtual printer simulated partial write; delivery is uncertain', true)
    }
    if (fault === 'timeout') throw new PrintError(504, 'DRIVER_TIMEOUT', 'Virtual printer simulated timeout; delivery is uncertain', true)
    await writeFile(join(this.directory, `${jobId}.bin`), data, { flag: 'wx', mode: 0o600 })

    return { state: 'simulated', reference: jobId }
  }

  /** Tickets may contain personal data: bounded age and count. */
  async cleanup(now = Date.now()): Promise<number> {
    let files: string[]

    try { files = (await readdir(this.directory)).filter(f => f.endsWith('.bin')) } catch { return 0 }
    const entries = (await Promise.all(files.map(async f => {
      try { return { f, mtime: (await stat(join(this.directory, f))).mtimeMs } } catch { return undefined }
    }))).filter((e): e is { f: string; mtime: number } => !!e).sort((a, b) => b.mtime - a.mtime)
    const remove = entries.filter((e, i) => now - e.mtime > this.options.retentionMs || i >= this.options.maxFiles - 1)

    await Promise.all(remove.map(e => unlink(join(this.directory, e.f)).catch(() => undefined)))

    return remove.length
  }
}
