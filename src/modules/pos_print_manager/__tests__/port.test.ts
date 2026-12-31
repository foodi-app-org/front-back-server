/** @jest-environment node */
import { existsSync, writeFileSync } from 'node:fs'
import { createServer, Server } from 'node:net'
import Printer from 'esc-pos-printer'

import { EscposNetworkPrinterAdapter } from '../../pos_print_core/infrastructure/adapters/escpos-usb-printer.adapter'
import { PrintManagerHandle,startPrintManager } from '../main/bootstrap'
import { PosPrinter } from '../main/client'
import { ManagerConfig } from '../main/config'
import {
 activePrintManager, clearActivePrintManager, readRuntime, setActivePrintManager
} from '../main/runtime'
import {
 count, cups, fakeDriver, silent, testConfig
} from './support'

const occupy = (): Promise<{ server: Server; port: number }> => new Promise(resolve => {
  const server = createServer()

  server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as { port: number }).port }))
})
const sale = { date: '2026-12-01 10:00', store: { storeName: 'Remo', NitStore: '1' }, client: null, products: [{ cantProducts: 1, comments: '', products: { pName: 'Arepa', ProPrice: 5000, dataExtra: [], dataOptional: [] } }], totals: { grandTotalAfterGlobalDiscount: 5000 }, info: { pCodeRef: 'R1' } }

describe('connection lost', () => {
  it('after the job was sent → uncertain (it may have printed); nothing listening → service off', async () => {
    const server = createServer(socket => { socket.once('data', () => { socket.destroy() }) })
    const port = await new Promise<number>(resolve => server.listen(0, '127.0.0.1', () => { resolve((server.address() as { port: number }).port) }))
    const failure = async () => {
      const printer = new PosPrinter('POS-80', { baseUrl: `http://localhost:${port}` })

      printer.text('Arepa')

      return await printer.print().then(() => null, (error: unknown) => error)
    }

    expect(await failure()).toMatchObject({ code: 'PRINT_MANAGER_UNAVAILABLE', uncertain: true })
    await new Promise(resolve => server.close(resolve))
    expect(await failure()).toMatchObject({ code: 'PRINT_MANAGER_UNAVAILABLE', uncertain: false })
  })
})

describe('random port', () => {
  it('preferred port taken by another program → OS-assigned port, published in /health and runtime.json', async () => {
    const foreign = await occupy()
    const warns: string[] = []
    const cfg: ManagerConfig = { ...testConfig(), port: foreign.port }
    const h = (await startPrintManager(cfg, { ...silent, warn: m => warns.push(m) }, [fakeDriver([cups('POS-80')])], 0))!

    expect(h.port).not.toBe(foreign.port)
    expect(warns.join()).toContain(`Port ${foreign.port} is used by another program`)
    expect(readRuntime(cfg.runtimeFile)).toMatchObject({ service: 'pos-print-manager', port: h.port, pid: process.pid })
    const health = await (await fetch(`http://localhost:${h.port}/health`)).json()

    expect(health.port).toBe(h.port)
    expect(await (await fetch(`http://[::1]:${h.port}/printers`)).json()).toEqual(['POS-80'])
    await h.close()
    expect(existsSync(cfg.runtimeFile)).toBe(false)
    expect(foreign.server.listening).toBe(true)
    foreign.server.close()
  })
  it('PRINT_MANAGER_PORT=0 always uses a random port', async () => {
    const h1 = (await startPrintManager({ ...testConfig({ PRINT_MANAGER_PORT: '0' }) }, silent, [fakeDriver([])], 0))!
    const h2 = (await startPrintManager({ ...testConfig({ PRINT_MANAGER_PORT: '0' }) }, silent, [fakeDriver([])], 0))!

    expect(h1.port).toBeGreaterThan(0)
    expect(h1.port).not.toBe(h2.port)
    await h1.close(); await h2.close()
  })
  it('another POS instance on the preferred port is never duplicated', async () => {
    const h = (await startPrintManager({ ...testConfig() }, silent, [fakeDriver([])], 0))!

    await expect(startPrintManager({ ...testConfig(), port: h.port }, silent, [fakeDriver([])], 0)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    await h.close()
  })
  it('runtime.json of another process is not deleted on close', async () => {
    const cfg = testConfig()
    const h = (await startPrintManager(cfg, silent, [fakeDriver([])], 0))!

    writeFileSync(cfg.runtimeFile, JSON.stringify({ service: 'pos-print-manager', port: 1234, pid: process.pid + 1, startedAt: '' }))
    await h.close()
    expect(readRuntime(cfg.runtimeFile)?.port).toBe(1234)
  })
})

describe('backend adapter works on any port', () => {
  let h: PrintManagerHandle
  let driver: ReturnType<typeof fakeDriver>

  beforeAll(async () => {
    driver = fakeDriver([cups('Xprinter_USB_Printer_Port', 'Xprinter')])
    h = (await startPrintManager({ ...testConfig({ PRINT_MANAGER_PORT: '0' }) }, silent, [driver], 0))!
  })
  afterAll(() => h.close())
  beforeEach(() => { driver.jobs.length = 0 })

  it('prints in-process: random port, no HTTP, no global fetch (node16 packaged build)', async () => {
    expect(activePrintManager()?.port).toBe(h.port)
    const saved = global.fetch

    // Simulate Node 16: fetch does not exist.
    ;(global as { fetch?: typeof fetch }).fetch = undefined
    try {
      expect(await new EscposNetworkPrinterAdapter().print(sale, { width: 32, copies: 2 })).toBe(true)
    } finally { global.fetch = saved }
    expect(driver.jobs).toHaveLength(1)
    expect(count(driver.jobs[0].bytes, [29, 86, 65])).toBe(2)
  })
  it('in-process errors are explicit, never false success', async () => {
    await expect((() => { const p = new PosPrinter('No existe')

 p.text('x')

 return p.print() })()).rejects.toMatchObject({ code: 'PRINTER_NOT_FOUND' })
    expect(await new EscposNetworkPrinterAdapter().print(sale, { printer: 'Cocina' })).toBe(false)
  })
  it('out of process: reads the published port from runtime.json and uses node:http', async () => {
    clearActivePrintManager(h.manager)
    const saved = process.env.PRINT_MANAGER_CONFIG_DIR

    process.env.PRINT_MANAGER_CONFIG_DIR = require('node:path').dirname(h.store.file)
    const savedFetch = global.fetch

    ;(global as { fetch?: typeof fetch }).fetch = undefined
    try {
      const p = new PosPrinter()

      expect(await p.getPrinters()).toEqual(['Xprinter_USB_Printer_Port'])
      p.setPrinterName('Xprinter_USB_Printer_Port'); p.text('Hola ñ\n'); p.cut()
      expect(await p.print()).toMatchObject({ success: true })
      expect(driver.jobs).toHaveLength(1)
      const bad = new PosPrinter('Nope')

 bad.text('x')
      await expect(bad.print()).rejects.toMatchObject({ status: 404, code: 'PRINTER_NOT_FOUND' })
      await expect(new PosPrinter(undefined, { baseUrl: 'http://localhost:1' }).getPrinters()).rejects.toMatchObject({ code: 'PRINT_MANAGER_UNAVAILABLE' })
    } finally {
      global.fetch = savedFetch
      if (saved === undefined) delete process.env.PRINT_MANAGER_CONFIG_DIR; else process.env.PRINT_MANAGER_CONFIG_DIR = saved
      setActivePrintManager(h.manager, h.port, h.store)
    }
  })
})

describe('PosPrinter is a drop-in for esc-pos-printer', () => {
  it('produces exactly the same request body as the library', async () => {
    let libraryBody = ''
    const spy = jest.spyOn(global, 'fetch').mockImplementation(async (_url, init) => { libraryBody = String(init?.body)

 return new Response('{}', { status: 200 }) })
    const script = (p: Printer | PosPrinter): void => {
      p.setPrinterName('Caja'); p.justify('justifyCenter' as never); p.setEmphasis(true); p.text('Título ñ\n'); p.selectPrintMode('MODE_DOUBLE_WIDTH' as never); p.selectPrintMode()
      p.printBase64Image('aGVsbG8=', 'IMG_DOUBLE_WIDTH' as never); p.barcode('ABC', 'BARCODE_CODE39' as never); p.qrCode('R1', 6); p.feed(2); p.feed(); p.cut(); p.close()
    }
    const lib = new Printer(undefined, { textSpecial: true, key: 'k' })

 script(lib); await lib.print()
    const ours = new PosPrinter(undefined, { textSpecial: true, key: 'k' })

 script(ours)
    expect(JSON.parse(JSON.stringify(ours.body()))).toEqual(JSON.parse(libraryBody))
    spy.mockRestore()
  })
})

describe('discovery never trusts a remembered port', () => {
  it('a stale runtime.json pointing at another program sends it nothing', async () => {
    const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
    const { tmpdir } = require('node:os') as typeof import('node:os')
    const { join } = require('node:path') as typeof import('node:path')
    const http = require('node:http') as typeof import('node:http')
    const hits: string[] = []
    const foreign = http.createServer((req, res) => { hits.push(`${req.method} ${req.url}`); res.end('{}') })

    await new Promise<void>(resolve => foreign.listen(0, '127.0.0.1', resolve))
    const port = (foreign.address() as { port: number }).port
    const dir = mkdtempSync(join(tmpdir(), 'pm-stale-'))

    writeFileSync(join(dir, 'runtime.json'), JSON.stringify({ service: 'pos-print-manager', port, pid: process.pid, startedAt: new Date().toISOString() }))
    const saved = process.env.PRINT_MANAGER_CONFIG_DIR
    const previous = activePrintManager()

    if (previous) clearActivePrintManager(previous.manager)
    process.env.PRINT_MANAGER_CONFIG_DIR = dir
    try {
      const p = new PosPrinter('Any')

 p.text('x')
      await expect(p.print()).rejects.toMatchObject({ code: 'PRINT_MANAGER_UNAVAILABLE' })
      expect(hits.filter(h => h.startsWith('POST'))).toEqual([])
    } finally {
      if (saved === undefined) delete process.env.PRINT_MANAGER_CONFIG_DIR; else process.env.PRINT_MANAGER_CONFIG_DIR = saved
      if (previous) setActivePrintManager(previous.manager, previous.port, previous.store)
      await new Promise<void>(resolve => foreign.close(() => resolve()))
    }
  })
})
