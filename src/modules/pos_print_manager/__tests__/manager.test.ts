/** @jest-environment node */
import { PrintManager } from '../application/manager'
import { Device, PrintError } from '../domain/types'
import { ConfigStore } from '../infrastructure/config-store'
import {
 cups, fakeDriver, req, silent, testConfig
} from './support'

const virtual: Device = { name: 'Virtual Receipt Printer', target: 'virtual', transport: 'virtual', protocol: 'escpos', profile: cups('x').profile }
const text = (printer: string, t = 'x') => req([{ type: 'text', payload: t }], printer)

async function withStore(defaultPrinter?: string): Promise<ConfigStore> {
  const cfg = testConfig()
  const store = new ConfigStore(cfg.configFile, silent)

  await store.load()
  if (defaultPrinter) await store.update(c => ({ ...c, defaultPrinter }))

  return store
}

describe('listing and selection', () => {
  it('serves ESC/POS and unknown queues, excludes other protocols, thermal first', async () => {
    const d = fakeDriver([cups('Office', 'HP LaserJet'), cups('Microsoft_Print_to_PDF'), cups('Generic', 'USB printer', { isDefault: true }), cups('Xprinter_USB_Printer_Port', 'Xprinter'), cups('TSP143')])

    expect(await new PrintManager([d], testConfig(), silent).list()).toEqual(['Xprinter_USB_Printer_Port', 'Generic'])
  })
  it('regression: the virtual printer never replaces a physical one implicitly', async () => {
    const phys = fakeDriver([cups('Xprinter_USB_Printer_Port', 'Xprinter')]), virt = fakeDriver([virtual], { name: 'virtual' })

    expect(await new PrintManager([phys, virt], testConfig(), silent).list()).toEqual(['Xprinter_USB_Printer_Port'])
    // Physical printer disconnected: empty list, the client fails explicitly instead of "printing" to a file.
    expect(await new PrintManager([fakeDriver([]), virt], testConfig(), silent).list()).toEqual([])
    // Explicitly chosen as default: listed first.
    expect(await new PrintManager([phys, virt], testConfig(), silent, await withStore('Virtual Receipt Printer')).list()).toEqual(['Virtual Receipt Printer', 'Xprinter_USB_Printer_Port'])
  })
  it('configured default comes first so legacy clients using [0] print where the merchant chose', async () => {
    const d = fakeDriver([cups('Caja', 'POS-80'), cups('Cocina', 'POS-80', { isDefault: true })])

    expect(await new PrintManager([d], testConfig(), silent).list()).toEqual(['Cocina', 'Caja'])
    expect(await new PrintManager([d], testConfig(), silent, await withStore('Caja')).list()).toEqual(['Caja', 'Cocina'])
  })
  it('explicit queues restrict native discovery', async () => {
    const d = fakeDriver([cups('A'), cups('POS-80')])

    expect(await new PrintManager([d], testConfig({ PRINT_MANAGER_QUEUES: '["A"]' }), silent).list()).toEqual(['A'])
  })
  it('duplicate names do not take discovery down', async () => {
    const m = new PrintManager([fakeDriver([cups('POS')]), fakeDriver([{ ...cups('POS'), transport: 'tcp', target: '10.0.0.2' }], { name: 'tcp' })], testConfig(), silent)

    expect(await m.list()).toEqual(['POS'])
    expect(await m.health()).toMatchObject({ conflicts: ['POS'] })
  })
  it('one failing driver is reported; all failing → 503', async () => {
    const broken = { name: 'cups', list: async () => { throw new PrintError(503, 'DRIVER_UNAVAILABLE', 'x') }, submit: async () => ({ state: 'accepted' as const }) }
    const m = new PrintManager([broken, fakeDriver([cups('POS-80')])], testConfig(), silent)

    expect(await m.list()).toEqual(['POS-80'])
    expect((await m.health()).driverErrors).toEqual(['cups:DRIVER_UNAVAILABLE'])
    await expect(new PrintManager([broken], testConfig(), silent).list()).rejects.toMatchObject({ code: 'DISCOVERY_FAILED' })
  })
  it('discovery is cached and shared by concurrent callers', async () => {
    const d = fakeDriver([cups('POS-80')])
    const m = new PrintManager([d], testConfig(), silent)

    await Promise.all([m.list(), m.list(), m.details(), m.list()])
    expect(d.listCalls).toBe(1)
    m.invalidate(); await m.list()
    expect(d.listCalls).toBe(2)
  })
})

describe('jobs', () => {
  it('resolves Windows share names and configured aliases', async () => {
    const d = fakeDriver([{ ...cups('POS-80C (copia 1)'), transport: 'windows', aliases: ['POS80'] }])
    const store = await withStore()

    await store.update(c => ({ ...c, devices: { 'POS-80C (copia 1)': { alias: 'Caja' } } }))
    const m = new PrintManager([d], testConfig(), silent, store)

    await m.submit(text('POS80')); await m.submit(text('Caja'))
    expect(d.jobs.map(j => j.device.name)).toEqual(['POS-80C (copia 1)', 'POS-80C (copia 1)'])
  })
  it('state machine: ACCEPTED with metadata only', async () => {
    const m = new PrintManager([fakeDriver([cups('POS-80')])], testConfig(), silent)
    const r = await m.submit(text('POS-80', 'secreto cliente'))
    const job = m.jobs.get(r.jobId)!

    expect(job).toMatchObject({ state: 'ACCEPTED', printer: 'POS-80', transport: 'cups', commands: 1 })
    expect(job.bytes).toBeGreaterThan(0)
    expect(JSON.stringify(job)).not.toContain('secreto')
  })
  it('uncertain transport errors end in UNKNOWN; certain ones in FAILED; never PRINTED', async () => {
    const d = fakeDriver([cups('A'), cups('B')], { fail: dev => dev.name === 'A' ? new PrintError(504, 'DRIVER_TIMEOUT', 't', true) : new PrintError(502, 'DRIVER_FAILED', 'f') })
    const m = new PrintManager([d], testConfig(), silent)
    const a = m.submit(text('A')).catch((e: PrintError) => e), b = m.submit(text('B')).catch((e: PrintError) => e)

    expect(await a).toMatchObject({ code: 'DRIVER_TIMEOUT', uncertain: true })
    expect(await b).toMatchObject({ code: 'DRIVER_FAILED', uncertain: false })
    const h = await m.health()

    expect(h.jobs).toMatchObject({ unknown: 1, failed: 1, accepted: 0, errorsByTransport: { cups: 2 } })
  })
  it('a paused queue is resumed automatically once and then prints; if the OS refuses it fails with the manual instructions', async () => {
    const devices = [cups('POS', 'POS-80', { state: 'stopped' })]
    const resumed: string[] = []
    const d = { ...fakeDriver(devices), resumeQueue: async (device: Device) => { resumed.push(device.name); devices[0] = { ...devices[0], state: 'ready' } } }
    const m = new PrintManager([d], testConfig(), silent)

    await expect(m.submit(text('POS'))).resolves.toMatchObject({ ok: true })
    expect(resumed).toEqual(['POS'])
    const blocked = [cups('POS', 'POS-80', { state: 'stopped' })]
    const refused = { ...fakeDriver(blocked), resumeQueue: async () => { throw new PrintError(502, 'DRIVER_FAILED', 'x') } }

    await expect(new PrintManager([refused], testConfig(), silent).submit(text('POS'))).rejects.toMatchObject({ code: 'PRINTER_STOPPED' })
    const still = { ...fakeDriver([cups('POS', 'POS-80', { state: 'stopped' })]), resumeQueue: async () => undefined }

    await expect(new PrintManager([still], testConfig(), silent).submit(text('POS'))).rejects.toMatchObject({ code: 'PRINTER_STOPPED' })
    expect(refused.jobs).toHaveLength(0)
  })
  it('paused queue, missing printer and incompatible protocol fail before sending bytes', async () => {
    const d = fakeDriver([cups('POS', 'POS-80', { state: 'stopped' }), cups('TSP143IIIU')])
    const m = new PrintManager([d], testConfig(), silent)

    await expect(m.submit(text('POS'))).rejects.toMatchObject({ code: 'PRINTER_STOPPED' })
    await expect(m.submit(text('Nope'))).rejects.toMatchObject({ code: 'PRINTER_NOT_FOUND' })
    await expect(m.submit(text('TSP143IIIU'))).rejects.toMatchObject({ code: 'PROTOCOL_UNSUPPORTED' })
    expect(d.jobs).toHaveLength(0)
  })
  it('idempotency: same key+payload → one job; same key, other payload → 409', async () => {
    const d = fakeDriver([cups('POS-80')], { delayMs: 20 })
    const m = new PrintManager([d], testConfig(), silent)
    const [r1, r2] = await Promise.all([m.submit(text('POS-80'), 'sale-1'), m.submit(text('POS-80'), 'sale-1')])

    expect(r1.jobId).toBe(r2.jobId)
    expect(d.jobs).toHaveLength(1)
    await expect(m.submit(text('POS-80', 'otro'), 'sale-1')).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
    // Identical content without a key is a legitimate reprint.
    await m.submit(text('POS-80')); await m.submit(text('POS-80'))
    expect(d.jobs).toHaveLength(3)
  })
  it('per-printer FIFO; a blocked printer does not block the others (bulkhead)', async () => {
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const d = fakeDriver([cups('Lenta'), cups('Rapida')])
    const slowSubmit = d.submit.bind(d)

    d.submit = async (device, bytes, id) => { if (device.name === 'Lenta') await gate

 return slowSubmit(device, bytes, id) }
    const m = new PrintManager([d], testConfig(), silent)
    const slow = [m.submit(text('Lenta', '1')), m.submit(text('Lenta', '2'))]

    await m.submit(text('Rapida'))
    expect(d.jobs.map(j => j.device.name)).toEqual(['Rapida'])
    release(); await Promise.all(slow)
    expect(d.jobs.filter(j => j.device.name === 'Lenta').map(j => j.bytes.includes(Buffer.from('1')) ? 1 : 2)).toEqual([1, 2])
  })
  it('backpressure: per-printer and global limits', async () => {
    const d = fakeDriver([cups('POS-80')], { delayMs: 30 })
    const m = new PrintManager([d], testConfig(), silent)
    const ok = [1, 2, 3, 4].map(i => m.submit(text('POS-80', String(i))))

    await expect(m.submit(text('POS-80'))).rejects.toMatchObject({ code: 'QUEUE_FULL' })
    await Promise.all(ok)
  })
  it('stop drains in-flight jobs and refuses new ones', async () => {
    const d = fakeDriver([cups('POS-80')], { delayMs: 30 })
    const m = new PrintManager([d], testConfig(), silent)
    const p = m.submit(text('POS-80'))

    await m.stop()
    expect(d.jobs).toHaveLength(1)
    await p
    await expect(m.submit(text('POS-80'))).rejects.toMatchObject({ code: 'STOPPING' })
  })
  it('config changes apply without restart', async () => {
    const store = await withStore()
    const m = new PrintManager([fakeDriver([cups('A', 'POS-80'), cups('B', 'POS-80')])], testConfig(), silent, store)

    expect((await m.list())[0]).toBe('A')
    await store.update(c => ({ ...c, defaultPrinter: 'B', devices: { B: { profile: { widthDots: 512 } } } }))
    expect((await m.list())[0]).toBe('B')
    const details = await m.details() as Array<{ name: string; profile: { widthDots: number }; provenance: Record<string, string> }>

    expect(details.find(d => d.name === 'B')).toMatchObject({ profile: { widthDots: 512 }, provenance: { widthDots: 'configured' } })
  })
})
