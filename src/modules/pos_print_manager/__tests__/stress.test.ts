/** @jest-environment node */
import { defaultProfile,PrintError } from '../domain/types'
import { validateRequest } from '../domain/validation'
import { encode } from '../infrastructure/encoder'
import { startPrintManager } from '../main/bootstrap'
import {
 cups, fakeDriver, silent, testConfig
} from './support'

jest.setTimeout(120000)

/** Deterministic PRNG so failures are reproducible. */
const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0

 return seed / 2 ** 32 }

describe('concurrency over real HTTP (simulated transport, 5 ms per job)', () => {
  const results: Array<Record<string, number>> = []

  afterAll(() => { console.log('[stress]', JSON.stringify(results)) })

  it.each([1, 10, 50, 100])('%i concurrent requests: no lost, mixed or duplicated tickets', async n => {
    const printers = ['Caja', 'Cocina', 'Barra', 'Despacho']
    const driver = fakeDriver(printers.map(p => cups(p, 'POS-80')), { delayMs: 5 })
    // Large enough queues so the test measures throughput; backpressure is covered in manager.test.ts.
    const handle = (await startPrintManager({ ...testConfig(), maxPending: 1000, maxPerPrinter: 1000, maxRequests: 1000 }, silent, [driver], 0))!
    const before = process.memoryUsage().heapUsed
    const t0 = Date.now()
    const responses = await Promise.all(Array.from({ length: n }, (_, i) => fetch(`http://localhost:${handle.port}/print`, {
      method: 'POST',
      body: JSON.stringify({ printer: printers[i % printers.length], payload: [{ type: 'text', payload: `TICKET-${i}-INICIO\n` }, { type: 'text', payload: 'x'.repeat(200) + '\n' }, { type: 'text', payload: `TICKET-${i}-FIN\n` }, { type: 'cut' }] })
    }).then(r => r.status)))
    const ms = Date.now() - t0

    expect(responses.every(s => s === 200)).toBe(true)
    expect(driver.jobs).toHaveLength(n)
    for (const job of driver.jobs) {
      const text = job.bytes.toString('latin1')
      const ids = [...text.matchAll(/TICKET-(\d+)-(INICIO|FIN)/g)].map(m => m[1])

      // Each job carries exactly its own start and end markers: bytes from two tickets never mix.
      expect(ids).toHaveLength(2)
      expect(ids[0]).toBe(ids[1])
      expect(printers[Number(ids[0]) % printers.length]).toBe(job.device.name)
    }
    // FIFO per printer, in server arrival order (TCP connections may arrive in any order).
    for (const p of printers) {
      const created = driver.jobs.filter(j => j.device.name === p).map(j => handle.manager.jobs.get(j.jobId)!.createdAt)

      expect(created).toEqual([...created].sort((a, b) => a - b))
    }
    results.push({ n, ms, heapDeltaKb: Math.round((process.memoryUsage().heapUsed - before) / 1024) })
    await handle.close()
  })
})

describe('fuzzing', () => {
  const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]
  const values = (r: () => number): unknown => pick(r, [null, undefined, 0, -1, 1, 3, 256, 1e9, NaN, '', 'x', 'ñ', '\u0000', '漢', '\x1b@', true, false, [], {}, [1], { content: 'a' }, 'justifyCenter', 'MODE_EMPHASIZED', 'BARCODE_CODE128', 'IMG_DEFAULT', '4006381333931'])
  const types = ['text', 'textAsian', 'justify', 'setEmphasis', 'selectPrintMode', 'setFontA', 'feed', 'cut', 'close', 'pulse', 'qrCode', 'barcode', 'printBase64Image', 'setBarcodeHeight', 'setBarcodeWidth', 'commands', 'raw', '', '__proto__']

  it('3000 random payloads: only controlled PrintErrors, never crashes or raw bytes', async () => {
    const r = rng(42)
    let accepted = 0

    for (let i = 0; i < 3000; i++) {
      const payload = Array.from({ length: 1 + Math.floor(r() * 6) }, () => ({ type: pick(r, types), payload: values(r), extraData: values(r) }))
      const raw = pick(r, [{ printer: 'P', payload }, { printer: values(r), payload }, { payload }, payload, null, { printer: 'P', payload: values(r) }])

      try {
        const req = validateRequest(raw, 2500)
        const out = await encode(req, { ...defaultProfile, drawer: r() > 0.5 })

        expect(out[0]).toBe(27)
        accepted++
      } catch (e) {
        if (!(e instanceof PrintError)) throw e
        expect(e.status).toBeGreaterThanOrEqual(400)
        expect(e.status).toBeLessThan(600)
      }
    }
    expect(accepted).toBeGreaterThan(0)
  })
})
