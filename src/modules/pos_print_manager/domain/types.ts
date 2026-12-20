export type Transport = 'cups' | 'windows' | 'tcp' | 'virtual'
export type CodePage = 'cp437' | 'cp850' | 'cp858' | 'cp1252'
/** Wire protocol spoken by the device. Only protocols with a registered encoder are printable. */
export type Protocol = 'escpos' | 'star-prnt' | 'star-line' | 'zpl' | 'tspl' | 'cpcl' | 'office' | 'unknown'
export type Provenance = 'configured' | 'env' | 'documented' | 'estimated' | 'default'

export interface PrinterProfile {
  widthDots: number
  codePage: CodePage
  codePageId: number
  cut: 'full' | 'partial' | 'none'
  /** Lines fed by GS V 65/66 n so the last printed line clears the blade. */
  cutFeed: number
  /** Append a cut when the job does not end with one ('if-missing'), as the legacy server did. */
  autoCut: 'if-missing' | 'never'
  drawer: boolean
  raster: 'gs-v0' | 'esc-star'
  unicodeFont: string
  replaceUnsupported: boolean
  /** FS . — Chinese clones boot in GB18030 mode and print accents as hanzi; ignored elsewhere. */
  kanjiOff: boolean
  /** 'raster' for firmwares without GS ( k. */
  qr: 'native' | 'raster'
  dither: 'threshold' | 'floyd-steinberg'
  threshold: number
}
export type ProfileKey = keyof PrinterProfile

export type PrinterState = 'ready' | 'busy' | 'stopped' | 'offline' | 'unknown'
/** Normalized reasons, only when the OS reports them. */
export type PrinterReason = 'paper-out' | 'paper-low' | 'cover-open' | 'jam' | 'cutter-error' | 'offline' | 'paused' | 'other'

export interface Device {
  name: string
  transport: Transport
  target: string
  port?: number
  description?: string
  isDefault?: boolean
  /** Other names the legacy server exposed (Windows ShareName). */
  aliases?: string[]
  state?: PrinterState
  reasons?: PrinterReason[]
  /** Unfinished jobs reported by the operating system, when supported. */
  pendingJobs?: number
  /** Bonjour/DNS-SD destination (e.g. this machine's own shared printer seen again over the network): not a queue that can be deleted. */
  transient?: boolean
  stateReason?: string
  protocol?: Protocol
  model?: string
  profile: PrinterProfile
  provenance?: Partial<Record<ProfileKey, Provenance>>
}

export interface SubmitResult { reference?: string; state: 'accepted' | 'simulated' }
export interface Driver {
  readonly name: string
  list(): Promise<Device[]>
  submit(device: Device, bytes: Buffer, jobId: string): Promise<SubmitResult>
  /** Cancels every unfinished job of the OS queue. Absent when the transport has no spooler (tcp, virtual). */
  clearQueue?(device: Device): Promise<void>
  /** Resumes a paused OS queue (does not touch its jobs: pending ones will print). */
  resumeQueue?(device: Device): Promise<void>
  /** Removes the printer (queue) from the operating system. Absent when the transport has no OS registry (tcp, virtual). */
  removePrinter?(device: Device): Promise<void>
}

export interface PrintCommand { type: string; payload?: unknown; extraData?: unknown }
export interface PrintRequest { printer: string; payload: PrintCommand[]; textSpecial: boolean; key?: string }
export interface Logger { info(message: string): void; warn(message: string): void; error(message: string): void }

/**
 * `uncertain`: the device may have received bytes (timeout/close after connect or write).
 * Such jobs are never retried automatically.
 */
export class PrintError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly uncertain = false) {
    super(message)
    this.name = 'PrintError'
  }
}
export const invalid = (message: string): never => { throw new PrintError(400, 'INVALID_REQUEST', message) }
export const unsupported = (message: string): never => { throw new PrintError(422, 'UNSUPPORTED_COMMAND', message) }

export const defaultProfile: PrinterProfile = {
  widthDots: 576,
  codePage: 'cp850',
  codePageId: 2,
  cut: 'full',
  cutFeed: 3,
  autoCut: 'if-missing',
  drawer: false,
  raster: 'gs-v0',
  unicodeFont: 'monospace',
  replaceUnsupported: false,
  kanjiOff: true,
  qr: 'native',
  dither: 'threshold',
  threshold: 128
}
