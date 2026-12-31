/** @jest-environment node */
import { createServer } from 'node:net'

import { defaultProfile } from '../domain/types'
import { CupsDriver } from '../infrastructure/drivers'
import { run } from '../infrastructure/process'
import {
 LIST_SCRIPT, POWERSHELL, psArgs, SEND_SCRIPT, WindowsDriver
} from '../infrastructure/windows'
import {
 bootstrapPrintManager, nativeDrivers, stopPrintManager
} from '../main/bootstrap'
import { silent, tempDir } from './support'

const posix = process.platform !== 'win32'
const itPosix = posix ? it : it.skip

describe('process runner (real binaries, no shell)', () => {
  itPosix('stdout, stdin and exit codes', async () => {
    expect(await run('/bin/echo', ['hola'])).toBe('hola\n')
    expect(await run('/bin/cat', [], Buffer.from([27, 64, 0xa4]))).toBe(Buffer.from([27, 64, 0xa4]).toString('utf8'))
    await expect(run('/usr/bin/false', [])).rejects.toMatchObject({ code: 'DRIVER_FAILED', uncertain: false })
    await expect(run('/no/such/binary', [])).rejects.toMatchObject({ code: 'DRIVER_UNAVAILABLE' })
  })
  itPosix('shell metacharacters in arguments are inert', async () => {
    expect(await run('/bin/echo', ['$(touch /tmp/pwned); `id`; | rm -rf'])).toBe('$(touch /tmp/pwned); `id`; | rm -rf\n')
  })
  itPosix('timeouts: uncertain only when bytes were being printed', async () => {
    await expect(run('/bin/sleep', ['5'], undefined, 100)).rejects.toMatchObject({ code: 'DRIVER_TIMEOUT', uncertain: false })
    await expect(run('/bin/sleep', ['5'], Buffer.from('x'), 100)).rejects.toMatchObject({ code: 'DRIVER_TIMEOUT', uncertain: true })
  })
  itPosix('emptyOnError: lpstat with no destinations (exit 1)', async () => {
    expect(await run('/bin/sh', ['-c', 'echo "lpstat: No hay destinos." >&2; exit 1'], undefined, 2000, /^/)).toBe('')
  })
})

describe('WindowsDriver (mocked PowerShell)', () => {
  it('constant scripts; name and bytes only via stdin JSON', async () => {
    const calls: Array<{ cmd: string; args: string[]; input?: Buffer }> = []
    const runner = (async (cmd: string, args: string[], input?: Buffer) => {
      calls.push({ cmd, args, input })

      return input ? '42' : JSON.stringify([{ Name: 'Caja \'Principal\' ñ', ShareName: 'CAJA', PrinterStatus: 3 }])
    }) as typeof run
    const d = new WindowsDriver(defaultProfile, runner)
    const [device] = await d.list()

    expect(device).toMatchObject({ name: 'Caja \'Principal\' ñ', aliases: ['CAJA'], transport: 'windows' })
    expect(await d.submit(device, Buffer.from([27, 64]), 'job')).toEqual({ state: 'accepted', reference: '42' })
    expect(calls[0]).toMatchObject({ cmd: POWERSHELL, args: psArgs(LIST_SCRIPT) })
    expect(calls[1].args).toEqual(psArgs(SEND_SCRIPT))
    expect(calls[1].args.join(' ')).not.toContain('Principal')
    expect(JSON.parse(calls[1].input!.toString('utf8'))).toEqual({ name: 'Caja \'Principal\' ñ', data: 'G0A=', title: 'POS-job' })
    const script = Buffer.from(psArgs(SEND_SCRIPT)[4], 'base64').toString('utf16le')

    expect(script).toContain('pDatatype="RAW"')
    expect(script).toContain('WritePrinter')
  })
})

describe('bootstrap', () => {
  it('native driver per platform', () => {
    expect(nativeDrivers('darwin')[0]).toBeInstanceOf(CupsDriver)
    expect(nativeDrivers('linux')[0]).toBeInstanceOf(CupsDriver)
    expect(nativeDrivers('win32')[0]).toBeInstanceOf(WindowsDriver)
    expect(nativeDrivers('aix')).toEqual([])
  })
  it('managed start is idempotent and non fatal; stop drains and is bounded', async () => {
    const port = await new Promise<number>(r => { const s = createServer()

 s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port

 s.close(() => r(p)) }) })
    const saved = { ...process.env }

    Object.assign(process.env, { PRINT_MANAGER_PORT: String(port), PRINT_MANAGER_CONFIG_DIR: tempDir(), PRINT_MANAGER_QUEUES: '["__none__"]' })
    try {
      const [a, b] = await Promise.all([bootstrapPrintManager(silent), bootstrapPrintManager(silent)])

      expect(a).toBeDefined()
      expect(a).toBe(b)
      expect(a!.port).toBe(port)
      await stopPrintManager(1000)
      expect(await bootstrapPrintManager(silent)).toBeUndefined()
    } finally { process.env = saved }
  })
})
