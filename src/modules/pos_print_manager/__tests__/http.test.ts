/** @jest-environment node */
import {
 existsSync, readFileSync, writeFileSync
} from 'node:fs'
import { request } from 'node:http'
import { createServer, Server } from 'node:net'
import { join } from 'node:path'
import Printer from 'esc-pos-printer'

import { EscposNetworkPrinterAdapter } from '../../pos_print_core/infrastructure/adapters/escpos-usb-printer.adapter'
import { PrintError } from '../domain/types'
import { setSharpForTests } from '../infrastructure/images'
import { PrintManagerHandle,startPrintManager } from '../main/bootstrap'
import {
 count, cups, FakeDriver, fakeDriver, silent, testConfig
} from './support'

const realFetch = global.fetch
/** Text lines as printed: ReceiptPrinter separates lines with ESC d 1 as well as LF. */
const printedLines = (bytes: Buffer): string[] => bytes.toString('latin1').split(/\n|\x1bd[\s\S]/).map(l => l.replace(/\x1b[!aEMt][\s\S]|\x1b[@]|\x1c\.|[\x00-\x1f]/g, ''))
let handle: PrintManagerHandle
let driver: FakeDriver
let base: string

/** esc-pos-printer hardcodes http://localhost:8000: route it to the test port without touching the library. */
beforeAll(async () => {
  driver = fakeDriver([cups('Xprinter_USB_Printer_Port', 'Xprinter USB Printer Port'), cups('Office', 'HP LaserJet'), cups('Pausada', 'POS-80', { state: 'stopped' })])
  handle = (await startPrintManager(testConfig(), silent, [driver], 0))!
  base = `http://localhost:${handle.port}`
  jest.spyOn(global, 'fetch').mockImplementation((url, init) => realFetch(String(url).replace('http://localhost:8000', base), init))
})
afterAll(async () => { jest.restoreAllMocks(); await handle.close() })
beforeEach(() => { driver.jobs.length = 0 })

const raw = (path: string, headers: Record<string, string>, method = 'GET', body?: string): Promise<{ status: number; text: string }> => new Promise((resolve, reject) => {
  const r = request({ host: '127.0.0.1', port: handle.port, path, method, headers }, res => {
    let text = ''

 res.setEncoding('utf8'); res.on('data', c => { text += c }); res.on('end', () => resolve({ status: res.statusCode!, text }))
  })

  r.on('error', reject); r.end(body)
})

describe('contract with esc-pos-printer@1.0.11 (real library)', () => {
  it('getPrinters → string[] of eligible printers', async () => {
    expect(await new Printer().getPrinters()).toEqual(['Xprinter_USB_Printer_Port', 'Pausada'])
  })
  it('print() sends JSON as text/plain and resolves only after the transport accepted it', async () => {
    const p = new Printer('Xprinter_USB_Printer_Port')

    p.text('Hola ñandú\n'); p.cut(); p.close()
    expect(await p.print()).toEqual({ success: true })
    expect(driver.jobs).toHaveLength(1)
    expect(driver.jobs[0].bytes.includes(Buffer.from([0x48, 0x6f, 0x6c, 0x61, 0x20, 0xa4]))).toBe(true)
  })
  it('a failed job is never reported as success (library throws)', async () => {
    await expect((() => { const p = new Printer('Pausada')

 p.text('x')

 return p.print() })()).rejects.toThrow('Failed to print')
    await expect((() => { const p = new Printer('No existe')

 p.text('x')

 return p.print() })()).rejects.toThrow('Failed to print')
    expect(driver.jobs).toHaveLength(0)
  })
  it('/print-test prints a Spanish test ticket', async () => {
    const r = await realFetch(`${base}/print-test`, { method: 'POST', body: JSON.stringify({ printer: 'Xprinter_USB_Printer_Port' }) })

    expect(r.status).toBe(200)
    expect(driver.jobs[0].bytes.includes(Buffer.from('PRUEBA POS'))).toBe(true)
  })
})

describe('pos_print_core adapter end-to-end', () => {
  const sale = (totals: unknown) => ({
    date: '2026-12-01 10:00', store: { storeName: 'Remo comidas', NitStore: '900.123' }, client: null,
    products: [{ cantProducts: 2, comments: 'Sin cebolla', products: { pName: 'Hamburguesa doble con queso y tocineta extra grande', ProPrice: 10000, dataExtra: [{ extraName: 'Papas', extraPrice: 3000, quantity: 1 }], dataOptional: [] } }],
    totals, info: { pCodeRef: 'ABC123' }
  })
  const totals = { subtotal: 23000, totalVat: 0, grandTotalAfterGlobalDiscount: 23000, paymentMethod: 'Efectivo' }
  const logo = (): string => {
    const { PNG } = require('pngjs')
    const img = new PNG({ width: 200, height: 40 })

    for (let i = 0; i < img.data.length; i += 4) { const x = (i / 4) % 200

 img.data[i] = img.data[i + 1] = img.data[i + 2] = x < 100 ? 0 : 255; img.data[i + 3] = 255 }

    return PNG.sync.write(img).toString('base64')
  }

  it('one copy prints and cuts once; five copies cut five times', async () => {
    const adapter = new EscposNetworkPrinterAdapter()

    expect(await adapter.print(sale(totals), { width: 32 })).toBe(true)
    expect(count(driver.jobs[0].bytes, [29, 86, 65])).toBe(1)
    expect(await adapter.print(sale(totals), { width: 32, copies: 5 })).toBe(true)
    expect(count(driver.jobs[1].bytes, [29, 86, 65])).toBe(5)
  })
  it('kitchen order (totals null) has no totals; long names stay within the line width', async () => {
    expect(await new EscposNetworkPrinterAdapter().print(sale(null), { width: 32 })).toBe(true)
    const lines = printedLines(driver.jobs[0].bytes)

    expect(lines.join('\n')).not.toMatch(/Total a pagar/i)
    const product = lines.filter(l => /Hamburguesa|tocineta|queso/.test(l))

    expect(product.length).toBeGreaterThan(1)
    expect(Math.max(...product.map(l => l.length))).toBeLessThanOrEqual(32)
  })
  it('explicit unavailable printer fails instead of redirecting', async () => {
    expect(await new EscposNetworkPrinterAdapter().print(sale(totals), { printer: 'Cocina' })).toBe(false)
    expect(driver.jobs).toHaveLength(0)
  })
  it('golden master: 58 mm receipt with logo, totals, QR and legend (pure-JS image path)', async () => {
    setSharpForTests(null)
    const date = jest.spyOn(Date.prototype, 'toLocaleDateString').mockReturnValue('1/12/2026')

    try {
      expect(await new EscposNetworkPrinterAdapter().print(sale(totals), { width: 32, header: 'Calle 10 # 20-30', footer: 'Vuelve pronto', logoBase64: logo() })).toBe(true)
    } finally { setSharpForTests(undefined); date.mockRestore() }
    const bytes = driver.jobs[0].bytes

    // Semantic checks against the ESC/POS spec before comparing bytes.
    expect([...bytes.subarray(0, 7)]).toEqual([27, 64, 28, 46, 27, 116, 2])
    expect(count(bytes, [29, 118, 48, 0])).toBe(1)
    expect(count(bytes, [29, 40, 107, 3, 0, 49, 81, 48])).toBe(1)
    expect(printedLines(bytes).join(' ')).toContain('Comprobante interno. No es factura')
    expect(printedLines(bytes)).toContainEqual(expect.stringMatching(/^TOTAL\s+\$23\.000$/))
    expect(count(bytes, [29, 86, 65])).toBe(1)
    const golden = join(__dirname, 'fixtures', 'receipt-58mm.hex')
    const hex = bytes.toString('hex').replace(/(.{64})/g, '$1\n')

    if (!existsSync(golden) || process.env.UPDATE_GOLDEN === '1') writeFileSync(golden, hex)
    expect(hex).toBe(readFileSync(golden, 'utf8'))
  })
})

describe('security', () => {
  it('CORS only for loopback origins; Private Network Access preflight', async () => {
    const ok = await realFetch(`${base}/printers`, { headers: { Origin: 'http://localhost:3000' } })

    expect(ok.headers.get('access-control-allow-origin')).toBe('http://localhost:3000')
    expect((await realFetch(`${base}/printers`, { headers: { Origin: 'https://evil.example' } })).status).toBe(403)
    const pre = await realFetch(`${base}/print`, { method: 'OPTIONS', headers: { Origin: 'http://localhost:3000', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Private-Network': 'true' } })

    expect(pre.status).toBe(204)
    expect(pre.headers.get('access-control-allow-private-network')).toBe('true')
  })
  it('DNS rebinding Host is rejected', async () => {
    expect((await raw('/printers', { Host: `evil.example:${handle.port}` })).status).toBe(403)
  })
  it('cash drawer from a browser origin requires the token', async () => {
    const body = JSON.stringify({ printer: 'Xprinter_USB_Printer_Port', payload: [{ type: 'pulse' }] })
    const r = await realFetch(`${base}/print`, { method: 'POST', body, headers: { Origin: 'http://localhost:3000' } })

    expect(r.status).toBe(403)
    expect((await r.json()).error).toBe('DRAWER_FORBIDDEN')
  })
  it('config API: local process allowed, browser denied without token', async () => {
    expect((await realFetch(`${base}/v1/config`, { headers: { Origin: 'http://localhost:3000' } })).status).toBe(401)
    const put = await realFetch(`${base}/v1/config`, { method: 'PUT', body: JSON.stringify({ version: 1, defaultPrinter: 'Pausada', devices: { Pausada: { profile: { widthDots: 576 } } } }) })

    expect(put.status).toBe(200)
    expect(await new Printer().getPrinters()).toEqual(['Pausada', 'Xprinter_USB_Printer_Port'])
    expect((await realFetch(`${base}/v1/config`, { method: 'PUT', body: '{"version":1,"devices":{"X":{"profile":{"cut":"no"}}}}' })).status).toBe(400)
    expect((await realFetch(`${base}/v1/config/devices/Pausada`, { method: 'DELETE' })).status).toBe(200)
    await realFetch(`${base}/v1/config`, { method: 'PUT', body: '{"version":1}' })
  })
  it('rejects corrupt payloads, unknown commands and oversized bodies before printing', async () => {
    const post = (body: string) => realFetch(`${base}/print`, { method: 'POST', body })

    expect((await post('{bad')).status).toBe(400)
    expect((await post(JSON.stringify({ printer: 'Xprinter_USB_Printer_Port', payload: [{ type: 'raw', payload: 'AAAA' }] }))).status).toBe(422)
    expect((await post(JSON.stringify({ printer: 'Xprinter_USB_Printer_Port', payload: [{ type: 'text', payload: 'a' }, { notype: 1 }] }))).status).toBe(400)
    expect((await raw('/print', { Host: `localhost:${handle.port}`, 'Content-Length': String(9 * 1024 * 1024) }, 'POST', 'x')).status).toBe(413)
    expect(driver.jobs).toHaveLength(0)
  })
})

describe('diagnostics', () => {
  it('/health exposes metrics; /v1/jobs/:id exposes metadata only', async () => {
    const r = await realFetch(`${base}/print`, { method: 'POST', body: JSON.stringify({ printer: 'Xprinter_USB_Printer_Port', payload: [{ type: 'text', payload: 'Cliente: Ana' }] }) })
    const { jobId } = await r.json()
    const job = await (await realFetch(`${base}/v1/jobs/${jobId}`)).json()

    expect(job).toMatchObject({ state: 'ACCEPTED', printer: 'Xprinter_USB_Printer_Port' })
    expect(JSON.stringify(job)).not.toContain('Ana')
    const health = await (await realFetch(`${base}/health`)).json()

    expect(health).toMatchObject({ ok: true, service: 'pos-print-manager', devices: 3 })
    expect(health.jobs.accepted).toBeGreaterThan(0)
    const details = await (await realFetch(`${base}/printers/details`)).json()

    expect(details.find((d: { name: string }) => d.name === 'Office')).toMatchObject({ protocol: 'office', eligible: false })
  })
})

describe('lifecycle', () => {
  it('port held by another program → PORT_IN_USE; by POS → ALREADY_RUNNING; never killed', async () => {
    const foreign: Server = createServer()

    await new Promise<void>(r => foreign.listen(0, '127.0.0.1', () => r()))
    const port = (foreign.address() as { port: number }).port

    await expect(startPrintManager({ ...testConfig(), port, portFallback: false }, silent, [fakeDriver([])], 0)).rejects.toMatchObject({ code: 'PORT_IN_USE' })
    await expect(startPrintManager({ ...testConfig(), port: handle.port }, silent, [fakeDriver([])], 0)).rejects.toBeInstanceOf(PrintError)
    await expect(startPrintManager({ ...testConfig(), port: handle.port }, silent, [fakeDriver([])], 0)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    expect(foreign.listening).toBe(true)
    foreign.close()
  })
  it('restart: close frees the port and a new instance starts', async () => {
    const h1 = (await startPrintManager({ ...testConfig() }, silent, [fakeDriver([])], 0))!
    const port = h1.port

    await h1.close()
    const h2 = (await startPrintManager({ ...testConfig(), port }, silent, [fakeDriver([])], 0))!

    expect(h2.port).toBe(port)
    await h2.close()
  })
})
