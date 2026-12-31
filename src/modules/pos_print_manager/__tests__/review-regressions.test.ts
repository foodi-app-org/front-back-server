/** @jest-environment node */
import { request } from 'node:http'
import Printer from 'esc-pos-printer'

import { PrintManager } from '../application/manager'
import { defaultProfile } from '../domain/types'
import { parseConfig } from '../infrastructure/config-store'
import { encode } from '../infrastructure/encoder'
import { PrintManagerHandle,startPrintManager } from '../main/bootstrap'
import {
 cups, FakeDriver, fakeDriver, req, silent, testConfig
} from './support'

const TOKEN = 'a'.repeat(32)
const realFetch = global.fetch
let handle: PrintManagerHandle, driver: FakeDriver, base: string

beforeAll(async () => {
  driver = fakeDriver([cups('POS-80')])
  handle = (await startPrintManager({ ...testConfig({ PRINT_MANAGER_TOKEN: TOKEN, PRINT_MANAGER_ALLOW_BROWSER: 'true', PRINT_MANAGER_ORIGINS: '["https://pos.example.com"]' }) }, silent, [driver], 0))!
  base = `http://localhost:${handle.port}`
  jest.spyOn(global, 'fetch').mockImplementation((url, init) => realFetch(String(url).replace('http://localhost:8000', base), init))
})
afterAll(async () => { jest.restoreAllMocks(); await handle.close() })

const body = (extra: object = {}) => JSON.stringify({ printer: 'POS-80', payload: [{ type: 'text', payload: 'x' }], ...extra })

describe('review: token mode', () => {
  it('P1: backend adapter (no Origin, no key) still prints when a token is configured', async () => {
    const p = new Printer('POS-80')

 p.text('venta'); p.cut()
    expect(await p.print()).toEqual({ success: true })
  })
  it('non-loopback browser origins need the token; with it they print', async () => {
    expect((await realFetch(`${base}/print`, { method: 'POST', body: body(), headers: { Origin: 'https://pos.example.com' } })).status).toBe(401)
    expect((await realFetch(`${base}/print`, { method: 'POST', body: body({ key: TOKEN }), headers: { Origin: 'https://pos.example.com' } })).status).toBe(200)
  })
  it('printer details are privileged', async () => {
    expect((await realFetch(`${base}/printers/details`, { headers: { Origin: 'http://localhost:3000' } })).status).toBe(401)
    expect((await realFetch(`${base}/printers/details`, { headers: { Origin: 'http://localhost:3000', Authorization: `Bearer ${TOKEN}` } })).status).toBe(200)
  })
  it('malformed escape in DELETE → 400, not 500', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const r = request({ host: '127.0.0.1', port: handle.port, method: 'DELETE', path: '/v1/config/devices/%E0%A4%A', headers: { Host: `localhost:${handle.port}`, Authorization: `Bearer ${TOKEN}` } }, res => { res.resume(); resolve(res.statusCode!) })

      r.on('error', reject); r.end()
    })

    expect(status).toBe(400)
  })
})

describe('review: input handling', () => {
  it('control characters in product text are stripped, the ticket still prints (no ESC injection)', async () => {
    const out = await encode(req([{ type: 'text', payload: 'Pan\x0b de\x1b@ yuca\n' }, { type: 'cut' }]), defaultProfile)

    expect(out.includes(Buffer.from('Pan de@ yuca\n'))).toBe(true)
    expect(out.subarray(7).includes(Buffer.from([27, 64]))).toBe(false)
  })
  it('custom models are literal keywords: no regex, no ReDoS; prototype keys rejected', async () => {
    const { identify } = await import('../domain/model-profiles')
    const c = parseConfig({ version: 1, models: [{ id: 'evil', match: '.*.*.*.*.*.*.*=' }, { id: 'caja', match: 'TM-T20|caja principal', profile: { widthDots: 576 } }] })
    const t0 = Date.now()

    expect(identify({ name: 'x'.repeat(5000) }, c.models).model).not.toBe('evil')
    expect(Date.now() - t0).toBeLessThan(200)
    expect(identify({ name: 'Caja_Principal' }, c.models)).toMatchObject({ model: 'caja', protocol: 'escpos', profile: { widthDots: 576 } })
    expect(identify({ name: 'EPSON tm-t20III' }, c.models).model).toBe('caja')
    expect(() => parseConfig({ version: 1, models: [{ id: 'x', match: 'a||b' }] })).toThrow()
    expect(() => parseConfig(JSON.parse('{"version":1,"devices":{"__proto__":{"alias":"x"}}}'))).toThrow()
    expect(Object.getPrototypeOf(parseConfig({ version: 1, devices: { alias: { alias: 'Caja' } } }).devices)).toBeNull()
  })
  it('an alias owned by another (unlisted) device is not published', async () => {
    const d = fakeDriver([{ ...cups('Office LaserJet'), transport: 'windows', aliases: ['X'] }, { ...cups('POS-80C'), transport: 'windows', aliases: ['X'] }])
    const m = new PrintManager([d], testConfig(), silent)

    expect(await m.list()).toEqual(['POS-80C'])
  })
  it('legacy Windows share names are listed after real names (index 0 unchanged)', async () => {
    const d = fakeDriver([{ ...cups('POS-80C'), transport: 'windows', aliases: ['POS80'] }, { ...cups('Cocina XP-80'), transport: 'windows' }])

    expect(await new PrintManager([d], testConfig(), silent).list()).toEqual(['Cocina XP-80', 'POS-80C', 'POS80'])
  })
})

describe('review: correctness and concurrency', () => {
  it('P1: TCP reset mid-transfer is UNKNOWN, never success', async () => {
    const { createServer } = await import('node:net')
    const { TcpDriver } = await import('../infrastructure/drivers')
    const server = createServer(s => s.once('data', () => s.resetAndDestroy()))

    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port

    await expect(new TcpDriver([], 5000).submit({ name: 'C', target: '127.0.0.1', port, transport: 'tcp', profile: defaultProfile }, Buffer.alloc(64 * 1024 * 1024, 65)))
      .rejects.toMatchObject({ uncertain: true })
    server.close()
  })
  it('certain failure frees the idempotency key so a retry prints', async () => {
    let fail = true
    const { PrintError } = await import('../domain/types')
    const d = fakeDriver([cups('POS-80')], { fail: () => fail ? new PrintError(502, 'TCP_FAILED', 'x') : undefined })
    const m = new PrintManager([d], testConfig(), silent)

    await expect(m.submit(req([{ type: 'text', payload: 'x' }], 'POS-80'), 'K')).rejects.toMatchObject({ code: 'TCP_FAILED' })
    fail = false
    await expect(m.submit(req([{ type: 'text', payload: 'x' }], 'POS-80'), 'K')).resolves.toMatchObject({ ok: true })
    expect(d.jobs).toHaveLength(1)
  })
  it('alias and real name share one FIFO and one per-printer limit', async () => {
    const d = fakeDriver([{ ...cups('EPSON TM-T20'), transport: 'windows', aliases: ['Caja'] }], { delayMs: 30 })
    const m = new PrintManager([d], testConfig(), silent)
    const ok = [m.submit(req([{ type: 'text', payload: '1' }], 'Caja')), m.submit(req([{ type: 'text', payload: '2' }], 'EPSON TM-T20')), m.submit(req([{ type: 'text', payload: '3' }], 'Caja')), m.submit(req([{ type: 'text', payload: '4' }], 'EPSON TM-T20'))]

    await new Promise(r => setTimeout(r, 5))
    await expect(m.submit(req([{ type: 'text', payload: '5' }], 'Caja'))).rejects.toMatchObject({ code: 'QUEUE_FULL' })
    await Promise.all(ok)
    expect(d.jobs.map(j => j.bytes.subarray(7, 8).toString())).toEqual(['1', '2', '3', '4'])
  })
  it('invalidate() during an in-flight discovery forces a fresh query', async () => {
    let calls = 0
    const slow = { name: 'slow', list: async () => { calls++; await new Promise(r => setTimeout(r, 30))

 return [cups(`POS-${calls}`)] }, submit: async () => ({ state: 'accepted' as const }) }
    const m = new PrintManager([slow], testConfig(), silent)
    const first = m.list()

    m.invalidate()
    expect(await m.list()).toEqual(['POS-2'])
    await first
  })
  it('CUPS clearQueue runs cancel -a on the queue and refuses option-like names', async () => {
    const { CupsDriver } = await import('../infrastructure/drivers')
    const calls: Array<[string, string[]]> = []
    const runner = (async (c: string, a: string[]) => { calls.push([c, a])

 return '' }) as never
    const driver = new CupsDriver(defaultProfile, runner)

    await driver.clearQueue({ name: 'Cocina', target: 'Cocina', transport: 'cups', profile: defaultProfile })
    expect(calls).toEqual([['/usr/bin/cancel', ['-a', 'Cocina']]])
    await expect(driver.clearQueue({ name: '-x', target: '-x', transport: 'cups', profile: defaultProfile })).rejects.toMatchObject({ code: 'QUEUE_CLEAR_UNSUPPORTED' })
    expect(calls).toHaveLength(1)
  })
  it('CUPS removePrinter runs lpadmin -x and refuses option-like names', async () => {
    const { CupsDriver } = await import('../infrastructure/drivers')
    const calls: Array<[string, string[]]> = []
    const driver = new CupsDriver(defaultProfile, (async (c: string, a: string[]) => { calls.push([c, a])

 return '' }) as never)

    await driver.removePrinter({ name: 'Cocina', target: 'Cocina', transport: 'cups', profile: defaultProfile })
    expect(calls).toEqual([['/usr/sbin/lpadmin', ['-x', 'Cocina']]])
    await expect(driver.removePrinter({ name: '-x', target: '-x', transport: 'cups', profile: defaultProfile })).rejects.toMatchObject({ code: 'PRINTER_REMOVE_UNSUPPORTED' })
  })
  it('CUPS resumeQueue runs cupsenable on the queue', async () => {
    const { CupsDriver } = await import('../infrastructure/drivers')
    const calls: Array<[string, string[]]> = []

    await new CupsDriver(defaultProfile, (async (c: string, a: string[]) => { calls.push([c, a])

 return '' }) as never)
      .resumeQueue({ name: 'Cocina', target: 'Cocina', transport: 'cups', profile: defaultProfile })
    expect(calls).toEqual([['/usr/sbin/cupsenable', ['Cocina']]])
  })
  it('CUPS scheduler down is an error, "no destinations" is an empty list', async () => {
    const { CupsDriver, NO_DESTINATIONS } = await import('../infrastructure/drivers')
    const emulate = (stderr: string) => (async (_c: string, _a: string[], _i?: Buffer, _t?: number, re?: RegExp) => {
      if (re && re.test(stderr)) return ''
      throw new (await import('../domain/types')).PrintError(502, 'DRIVER_FAILED', 'x')
    }) as never

    expect(await new CupsDriver(defaultProfile, emulate('lpstat: No destinations added.')).list()).toEqual([])
    expect(await new CupsDriver(defaultProfile, emulate('lpstat: No se han añadido destinos.')).list()).toEqual([])
    await expect(new CupsDriver(defaultProfile, emulate('lpstat: Unable to connect to server: Connection refused')).list()).rejects.toMatchObject({ code: 'DRIVER_FAILED' })
    expect(NO_DESTINATIONS.test('lpstat: Unable to connect to server')).toBe(false)
  })
  it('Unicode lines wider than the paper wrap instead of being clipped (sharp available)', async () => {
    const { loadSharp } = await import('../infrastructure/images')

    if (!loadSharp()) return
    const one = await encode(req([{ type: 'text', payload: '漢字\n' }], 'P', true), { ...defaultProfile, widthDots: 384, autoCut: 'never' })
    const long = await encode(req([{ type: 'text', payload: '漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字\n' }], 'P', true), { ...defaultProfile, widthDots: 384, autoCut: 'never' })
    const headers = (b: Buffer) => { let n = 0

 for (let i = b.indexOf(Buffer.from([29, 118, 48, 0])); i >= 0; i = b.indexOf(Buffer.from([29, 118, 48, 0]), i + 1)) n++

 return n }

    expect(headers(one)).toBe(1)
    expect(headers(long)).toBeGreaterThanOrEqual(2)
  })
})
