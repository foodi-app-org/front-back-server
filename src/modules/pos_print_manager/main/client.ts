import { request } from 'node:http'

import { PrintCommand, PrintError } from '../domain/types'
import { validateRequest } from '../domain/validation'
import { probeOwner } from '../infrastructure/http'
import { loadConfig } from './config'
import { activePrintManager, readRuntime } from './runtime'

/** A runtime.json left by a crashed process must not route jobs to whoever reuses its port. */
const alive = (pid: number): boolean => {
  try { process.kill(pid, 0)

 return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

/** ESC/POS Font A uses 12 horizontal dots per character. */
export const FONT_A_DOTS = 12

/**
 * Drop-in replacement for `esc-pos-printer`'s Printer (same methods and payload) that does not depend on
 * port 8000 nor on global fetch (absent in the node16 packaged build):
 * - same process as the print manager → calls it directly;
 * - otherwise → HTTP to the port published in runtime.json (or `baseUrl`).
 */
export class PosPrinter {
  private results: PrintCommand[] = []

  private printerName: string

  private textSpecial: boolean

  private textAsian: boolean

  private key?: string

  private readonly options: { baseUrl?: string; idempotencyKey?: string }

  constructor(printerName?: string, config?: { textAsian?: boolean; textSpecial?: boolean; key?: string; baseUrl?: string; idempotencyKey?: string }) {
    this.printerName = printerName ?? ''
    this.textSpecial = config?.textSpecial ?? false
    this.textAsian = config?.textAsian ?? false
    this.key = config?.key
    this.options = { baseUrl: config?.baseUrl, idempotencyKey: config?.idempotencyKey }
  }

  setPrinterName(printerName: string): void { this.printerName = printerName }

  setKey(key: string): void { this.key = key }

  setPrinterTextAsian(value: boolean): void { this.textAsian = value }

  setPrinterTextSpecial(value: boolean): void { this.textSpecial = value }

  selectPrintMode(mode?: string): void { this.results.push({ type: 'selectPrintMode', payload: mode ?? undefined }) }

  justify(mode: string): void { this.results.push({ type: 'justify', payload: mode }) }

  printBase64Image(imageBase64: string, imageMode?: string): void { this.results.push({ type: 'printBase64Image', payload: imageBase64, extraData: imageMode ?? 'IMG_DEFAULT' }) }

  text(text: string): void { this.results.push({ type: this.textAsian ? 'textAsian' : 'text', payload: text }) }

  barcode(value: string, mode?: string): void { this.results.push({ type: 'barcode', payload: value, extraData: mode }) }

  qrCode(value: string, size?: number, model?: string): void { this.results.push({ type: 'qrCode', payload: { content: value, size: size ?? 3, model: model ?? 'QR_MODEL_2' } }) }

  feed(value?: number): void { this.results.push({ type: 'feed', payload: value ?? undefined }) }

  setEmphasis(value: boolean): void { this.results.push({ type: 'setEmphasis', payload: value }) }

  cut(): void { this.results.push({ type: 'cut' }) }

  close(): void { this.results.push({ type: 'close' }) }

  pulse(): void { this.results.push({ type: 'pulse' }) }

  /** Same body the library sends. */
  body(): { key?: string; printer: string; payload: PrintCommand[]; textSpecial: boolean } {
    return { key: this.key, printer: this.printerName, payload: this.results, textSpecial: this.textSpecial }
  }

  async print(): Promise<{ success: boolean; jobId?: string }> {
    const local = this.options.baseUrl ? undefined : activePrintManager()

    if (local) {
      // JSON round trip keeps exactly the HTTP semantics (undefined fields dropped) before validation.
      const req = validateRequest(JSON.parse(JSON.stringify(this.body())), 2500)
      const r = await local.manager.submit(req, this.options.idempotencyKey)

      return { success: true, jobId: r.jobId }
    }
    const res = await this.http('POST', '/print', JSON.stringify(this.body()))

    if (res.status < 200 || res.status >= 300) throw httpError(res)

    return { success: true, jobId: (JSON.parse(res.text) as { jobId?: string }).jobId }
  }

  async getPrinters(): Promise<string[]> {
    const local = this.options.baseUrl ? undefined : activePrintManager()

    if (local) return local.manager.list()
    const res = await this.http('GET', '/printers')

    if (res.status !== 200) throw httpError(res)

    return JSON.parse(res.text) as string[]
  }

  /**
   * Discovered port, re-read on every request (it may change on restart). A
   * remembered port proves nothing: the owner must answer /health as the POS
   * print manager before any job is sent (never to another program).
   */
  private async base(): Promise<URL> {
    if (this.options.baseUrl) return new URL(this.options.baseUrl)
    const config = loadConfig()
    const runtime = readRuntime(config.runtimeFile)
    const port = runtime && alive(runtime.pid) ? runtime.port : config.port

    if (!port) throw new PrintError(503, 'PRINT_MANAGER_UNAVAILABLE', 'Print manager is not running')
    if (await probeOwner(port) !== 'pos') throw new PrintError(503, 'PRINT_MANAGER_UNAVAILABLE', 'Print manager is not running')

    return new URL(`http://localhost:${port}`)
  }

  /** node:http instead of fetch: works on Node 16 (pkg build). */
  private async http(method: string, path: string, body?: string): Promise<{ status: number; text: string }> {
    const base = await this.base()

    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = { Host: `localhost:${base.port}`, ...(body !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) } : {}) }

      if (this.options.idempotencyKey) headers['Idempotency-Key'] = this.options.idempotencyKey
      let connected = false
      const r = request({ host: '127.0.0.1', port: Number(base.port), path, method, headers, timeout: 60000 }, res => {
        let text = ''

        res.setEncoding('utf8')
        res.on('data', (c: string) => { if (text.length < 1024 * 1024) text += c })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
      })

      r.on('socket', socket => { socket.once('connect', () => { connected = true }) })
      // A timeout after sending means the job may have printed.
      r.on('timeout', () => r.destroy(new PrintError(504, 'CLIENT_TIMEOUT', 'Print manager did not answer; delivery is uncertain', body !== undefined)))
      r.on('error', e => reject(e instanceof PrintError ? e : new PrintError(503, 'PRINT_MANAGER_UNAVAILABLE', 'Print manager is not reachable', connected && body !== undefined)))
      r.end(body)
    })
  }
}

function httpError(res: { status: number; text: string }): PrintError {
  try {
    const e = JSON.parse(res.text) as { error?: string; message?: string; uncertain?: boolean }

    return new PrintError(res.status, e.error ?? 'PRINT_FAILED', e.message ?? 'Print failed', e.uncertain === true)
  } catch { return new PrintError(res.status || 502, 'PRINT_FAILED', 'Print failed') }
}
