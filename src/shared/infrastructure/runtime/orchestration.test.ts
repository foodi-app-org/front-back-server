import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { invitationBaseUrl } from '../../../modules/employees/domain/invitation-token'
import {
  bindHost,
  createShutdown,
  DB_LOCKED_PREFIX,
  formatDbLockedLine,
  formatReadyLine,
  listenPort,
  publicOrigin,
  READY_PREFIX,
  runtimeAllowedOrigins
} from './orchestration'

describe('runtime orchestration contract', () => {
  it('reads the current LAN origin and ignores a snapshot from another instance', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'pos-lan-origin-')), 'services.json')
    const env = {
      POS_ORCHESTRATED: '1', POS_INSTANCE_ID: 'our-instance',
      POS_SERVICES_FILE: file, POS_PUBLIC_ORIGIN: 'http://localhost:30011'
    }
    const write = (instance: string, host: string, status = 'ready'): void =>
      writeFileSync(file, JSON.stringify({ instance, services: { lan: { host, status, port: 45678 } } }))

    write('other-instance', '192.168.1.5')
    expect(publicOrigin(env)).toBe('http://localhost:30011')
    write('our-instance', '192.168.1.5')
    expect(publicOrigin(env)).toBe('http://192.168.1.5:45678')
    write('our-instance', '10.0.0.2')
    expect(publicOrigin(env)).toBe('http://10.0.0.2:45678')
    write('our-instance', '10.0.0.2', 'stopped')
    expect(publicOrigin(env)).toBe('http://localhost:30011')
  })

  it('accepts PORT=0 and rejects invalid ports', () => {
    expect(listenPort(4000, { PORT: '0' })).toBe(0)
    expect(listenPort(4000, { PORT: '4321' })).toBe(4321)
    expect(listenPort(4000, { PORT: 'abc' })).toBe(4000)
    expect(listenPort(4000, { PORT: '70000' })).toBe(4000)
    expect(listenPort(4000, {})).toBe(4000)
  })

  it('keeps the historical bind (all interfaces) unless the launcher sets one', () => {
    expect(bindHost({})).toBeUndefined()
    expect(bindHost({ POS_BIND_HOST: '127.0.0.1' })).toBe('127.0.0.1')
  })

  it('normalizes runtime CORS origins and drops invalid entries', () => {
    expect(
      runtimeAllowedOrigins({
        POS_ALLOWED_ORIGINS: 'http://127.0.0.1:41234/, javascript:alert(1), nope, https://pos.local:8443/x'
      })
    ).toEqual(['http://127.0.0.1:41234', 'https://pos.local:8443'])
  })

  it('prints a single parseable READY line', () => {
    const line = formatReadyLine({
      service: 'backend',
      pid: 1,
      host: '127.0.0.1',
      port: 5555,
      graphqlPath: '/graphql',
      printManagerPort: null
    })

    expect(line.endsWith('\n')).toBe(true)
    expect(JSON.parse(line.slice(READY_PREFIX.length))).toMatchObject({ port: 5555 })
  })

  it('prints a single parseable DB_LOCKED line with the owner pid', () => {
    const line = formatDbLockedLine({ pid: 87253, startedAt: '2026-12-12T08:20:32.471Z' })

    expect(line.startsWith(DB_LOCKED_PREFIX)).toBe(true)
    expect(line.endsWith('\n')).toBe(true)
    expect(JSON.parse(line.slice(DB_LOCKED_PREFIX.length))).toEqual({ pid: 87253, startedAt: '2026-12-12T08:20:32.471Z' })
  })

  it('PORT=0 binds a real OS-assigned port even when the preferred one is busy', async () => {
    const blocker = createServer()

    await new Promise<void>(resolve => blocker.listen(0, '127.0.0.1', resolve))
    const busy = (blocker.address() as AddressInfo).port
    const server = createServer()
    const port = listenPort(busy, { PORT: '0' })

    await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve))
    const effective = (server.address() as AddressInfo).port

    expect(effective).not.toBe(busy)
    expect(effective).toBeGreaterThan(0)
    await new Promise(resolve => server.close(resolve))
    await new Promise(resolve => blocker.close(resolve))
  })
})

describe('invitation base URL with dynamic origins', () => {
  const saved = { ...process.env }

  afterEach(() => { process.env = { ...saved } })

  it('uses the origin published by the desktop shell', () => {
    process.env = { ...saved, NODE_ENV: 'production', INVITATION_BASE_URL: '', ADMIN_APP_URL: '', FRONT_URL: '' }
    delete process.env.ADMIN_APP_URL
    delete process.env.FRONT_URL
    process.env.POS_PUBLIC_ORIGIN = 'http://192.168.1.20:43117/'
    expect(publicOrigin()).toBe('http://192.168.1.20:43117')
    expect(invitationBaseUrl()).toBe('http://192.168.1.20:43117')
  })

  it('keeps explicit and production URLs ahead of the runtime origin', () => {
    process.env = { ...saved, NODE_ENV: 'production', POS_PUBLIC_ORIGIN: 'http://127.0.0.1:1' }
    process.env.INVITATION_BASE_URL = ''
    process.env.ADMIN_APP_URL = 'https://admin.example.com/'
    expect(invitationBaseUrl()).toBe('https://admin.example.com')
    process.env.INVITATION_BASE_URL = 'https://inv.example.com'
    expect(invitationBaseUrl()).toBe('https://inv.example.com')
  })
})

describe('parent watchdog', () => {
  const { PassThrough } = require('node:stream') as typeof import('node:stream')
  const { watchParent, runtimeHealth, reportSchemaFailure } = require('./orchestration') as typeof import('./orchestration')

  it('fires once when the launcher pipe closes', () => {
    const stdin = new PassThrough()
    const gone = jest.fn()

    expect(watchParent(gone, { POS_ORCHESTRATED: '1' }, stdin)).toBe(true)
    stdin.end()
    stdin.emit('close')

    return new Promise<void>(resolve => setTimeout(() => {
      expect(gone).toHaveBeenCalledTimes(1)
      resolve()
    }, 0))
  })

  it('is inert for standalone runs', () => {
    expect(watchParent(jest.fn(), {}, new PassThrough())).toBe(false)
  })

  it('exposes only the opaque instance id', () => {
    expect(runtimeHealth({ POS_INSTANCE_ID: 'abc' })).toEqual({ service: 'backend', status: 'ok', schema: 'ok', instance: 'abc' })
    reportSchemaFailure()
    expect(runtimeHealth({ POS_INSTANCE_ID: 'abc' })).toMatchObject({ status: 'ok', schema: 'failed' })
  })

  it('shuts down once, in order: cleanup, drain/close, exit (even if draining fails)', async () => {
    const calls: string[] = []
    let finishStop: (value?: unknown) => void = () => undefined
    const shutdown = createShutdown({
      cleanup: () => calls.push('cleanup'),
      stop: () => {
        calls.push('stop')

        return new Promise((_resolve, reject) => {
          finishStop = () => reject(new Error('drain failed'))
        })
      },
      exit: () => calls.push('exit')
    })

    shutdown()
    shutdown()
    expect(calls).toEqual(['cleanup', 'stop'])
    finishStop()
    await new Promise((resolve) => setTimeout(resolve, 0))
    shutdown()
    expect(calls).toEqual(['cleanup', 'stop', 'exit'])
  })

  it('sale aunque el drenaje nunca termine (sin servidores huérfanos)', async () => {
    const calls: string[] = []
    const shutdown = createShutdown({
      cleanup: () => calls.push('cleanup'),
      stop: () => new Promise(() => undefined),
      exit: () => calls.push('exit'),
      timeoutMs: 20,
      onTimeout: () => calls.push('timeout')
    })

    shutdown()
    expect(calls).toEqual(['cleanup'])
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(calls).toEqual(['cleanup', 'timeout', 'exit'])
  })
})
