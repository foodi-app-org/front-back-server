/** @jest-environment node */
import {
 promises as fs, readdirSync, utimesSync, writeFileSync
} from 'node:fs'
import {
 createServer, Server, Socket
} from 'node:net'
import { join } from 'node:path'

import { defaultProfile, Device } from '../domain/types'
import { ConfigStore, parseConfig } from '../infrastructure/config-store'
import { TcpDriver, VirtualDriver } from '../infrastructure/drivers'
import { loadConfig } from '../main/config'
import { silent, tempDir } from './support'

describe('ConfigStore', () => {
  const file = (): string => join(tempDir(), 'config.json')

  it('works with no file, persists atomically and reloads', async () => {
    const f = file()
    const s = new ConfigStore(f, silent)

    expect(await s.load()).toMatchObject({ version: 1, devices: {}, roles: {} })
    await s.update(c => ({ ...c, defaultPrinter: 'Caja', roles: { kitchen: 'Cocina' }, devices: { Caja: { alias: 'Principal', profile: { widthDots: 576, drawer: true } } } }))
    const again = new ConfigStore(f, silent)

    expect(await again.load()).toMatchObject({ defaultPrinter: 'Caja', roles: { kitchen: 'Cocina' }, devices: { Caja: { alias: 'Principal', profile: { widthDots: 576, drawer: true } } } })
    expect(readdirSync(join(f, '..')).filter(n => n.endsWith('.tmp'))).toEqual([])
  })
  it('corrupt file is quarantined and defaults are used', async () => {
    const f = file()

    writeFileSync(f, '{ not json')
    const warns: string[] = []
    const s = new ConfigStore(f, { ...silent, warn: m => warns.push(m) })

    expect((await s.load()).defaultPrinter).toBeUndefined()
    expect(readdirSync(join(f, '..')).some(n => n.startsWith('config.json.corrupt-'))).toBe(true)
    expect(warns.join()).toContain('Invalid config.json')
  })
  it('invalid schema is also quarantined; v0 (no version) migrates', async () => {
    expect(parseConfig({ defaultPrinter: 'X' })).toMatchObject({ version: 1, defaultPrinter: 'X' })
    expect(() => parseConfig({ version: 1, devices: { X: { profile: { widthDots: 99999 } } } })).toThrow()
    expect(() => parseConfig({ version: 1, roles: { admin: 'X' } })).toThrow()
    expect(() => parseConfig({ version: 1, models: [{ id: 'a', match: ' | ' }] })).toThrow()
  })
  it('newer version: read-only, never overwritten', async () => {
    const f = file()

    writeFileSync(f, JSON.stringify({ version: 99, defaultPrinter: 'X' }))
    const s = new ConfigStore(f, silent)

    await s.load()
    await expect(s.update(c => c)).rejects.toMatchObject({ code: 'CONFIG_READONLY' })
    expect(JSON.parse(await fs.readFile(f, 'utf8')).version).toBe(99)
  })
  it('concurrent updates are serialized; invalid updates leave the file untouched', async () => {
    const f = file()
    const s = new ConfigStore(f, silent)

    await s.load()
    await Promise.all(Array.from({ length: 20 }, (_, i) => s.update(c => ({ ...c, devices: { ...c.devices, [`P${i}`]: { alias: `A${i}` } } }))))
    expect(Object.keys(s.get().devices)).toHaveLength(20)
    await expect(s.update(c => ({ ...c, devices: { X: { profile: { cut: 'sideways' } } } }))).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    expect(Object.keys(JSON.parse(await fs.readFile(f, 'utf8')).devices)).toHaveLength(20)
  })
})

describe('environment config is optional', () => {
  it('no variables: enabled, port 8000, automatic discovery, files under ~/app_data', () => {
    const c = loadConfig({})

    expect(c).toMatchObject({ enabled: true, port: 8000, autoDiscover: true, virtual: false })
    expect(c.configFile).toMatch(/app_data[\\/]print-manager[\\/]config\.json$/)
    expect(c.virtualDirectory).toMatch(/app_data[\\/]print-manager[\\/]virtual$/)
  })
  it('virtual and DISCOVER_ALL=false keep automatic discovery (regression)', () => {
    expect(loadConfig({ PRINT_MANAGER_VIRTUAL: 'true' }).autoDiscover).toBe(true)
    expect(loadConfig({ PRINT_MANAGER_DISCOVER_ALL: 'false' }).autoDiscover).toBe(true)
  })
  it('TCP destinations only from configuration, IP literals only', () => {
    expect(() => loadConfig({ PRINT_MANAGER_TCP: '[{"name":"Cocina","host":"printer.local"}]' })).toThrow()
    expect(loadConfig({ PRINT_MANAGER_TCP: '[{"name":"Cocina","host":"192.168.1.50","profile":{"widthDots":576}}]' }).envProfiles.Cocina).toEqual({ widthDots: 576 })
  })
})

describe('TcpDriver (AppSocket 9100)', () => {
  const device = (port: number): Device => ({ name: 'Cocina', target: '127.0.0.1', port, transport: 'tcp', profile: defaultProfile })
  const listen = (onSocket: (s: Socket) => void): Promise<{ server: Server; port: number }> => new Promise(resolve => {
    const server = createServer(onSocket)

    server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as { port: number }).port }))
  })

  it('delivers the exact bytes', async () => {
    const received: Buffer[] = []
    let done!: () => void
    const closed = new Promise<void>(r => { done = r })
    const { server, port } = await listen(s => { s.on('data', b => received.push(b)); s.on('end', () => { s.end(); done() }) })
    const bytes = Buffer.from([27, 64, 72, 111, 108, 97, 29, 86, 65, 3])

    await new TcpDriver([]).submit(device(port), bytes)
    await closed
    expect(Buffer.concat(received)).toEqual(bytes)
    server.close()
  })
  it('connection refused → certain failure', async () => {
    const { server, port } = await listen(() => undefined)

    await new Promise<void>(r => server.close(() => r()))
    await expect(new TcpDriver([], 500).submit(device(port), Buffer.from('x'))).rejects.toMatchObject({ code: 'TCP_FAILED', uncertain: false })
  })
  it('connected but printer never drains → uncertain (never retried)', async () => {
    const sockets: Socket[] = []
    const { server, port } = await listen(s => { sockets.push(s); s.pause() })
    const big = Buffer.alloc(32 * 1024 * 1024, 0x41)

    await expect(new TcpDriver([], 300).submit(device(port), big)).rejects.toMatchObject({ code: 'TCP_TIMEOUT', uncertain: true })
    sockets.forEach(s => s.destroy()); server.close()
  })
})

describe('VirtualDriver', () => {
  it('writes bytes, enforces retention and count, simulates faults', async () => {
    const dir = tempDir()
    const v = new VirtualDriver(dir, defaultProfile, { retentionMs: 1000, maxFiles: 3 })
    const [dev] = await v.list()

    for (let i = 0; i < 5; i++) await v.submit(dev, Buffer.from([i]), `job-${i}`)
    expect(readdirSync(dir).length).toBeLessThanOrEqual(3)
    const old = join(dir, 'job-old.bin')

 writeFileSync(old, 'x'); utimesSync(old, new Date(0), new Date(0))
    await v.cleanup()
    expect(readdirSync(dir)).not.toContain('job-old.bin')
    await expect(new VirtualDriver(dir, defaultProfile, { retentionMs: 1, maxFiles: 1, fault: 'paper-out' }).submit(dev, Buffer.from('x'), 'a')).rejects.toMatchObject({ code: 'PAPER_OUT', uncertain: false })
    await expect(new VirtualDriver(dir, defaultProfile, { retentionMs: 1e6, maxFiles: 10, fault: 'partial' }).submit(dev, Buffer.from('xx'), 'b')).rejects.toMatchObject({ code: 'PARTIAL_WRITE', uncertain: true })
    expect((await new VirtualDriver(dir, defaultProfile, { retentionMs: 1, maxFiles: 1, fault: 'offline' }).list())[0].state).toBe('offline')
  })
})
