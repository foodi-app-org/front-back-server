/** @jest-environment node */
import { isDevLoginAllowed } from '../controllers/auth.controller'

const req = (ip: string, headers: Record<string, string> = {}) => ({ ip, socket: {}, headers }) as never

describe('isDevLoginAllowed', () => {
  it('nunca en producción', () => {
    expect(isDevLoginAllowed(req('127.0.0.1'), { NODE_ENV: 'production', ALLOW_DEV_LOGIN: 'true' })).toBe(false)
  })

  it('por defecto solo en npm run dev, desde la misma máquina y sin proxy', () => {
    const env = { npm_lifecycle_event: 'dev' }

    expect(isDevLoginAllowed(req('::1'), env)).toBe(true)
    expect(isDevLoginAllowed(req('192.168.40.20'), env)).toBe(false)
    expect(isDevLoginAllowed(req('127.0.0.1', { 'x-forwarded-for': '8.8.8.8' }), env)).toBe(false)
    expect(isDevLoginAllowed(req('127.0.0.1'), {})).toBe(false)
  })

  it('ALLOW_DEV_LOGIN fuerza el valor fuera de producción', () => {
    expect(isDevLoginAllowed(req('192.168.40.20'), { ALLOW_DEV_LOGIN: 'true' })).toBe(true)
    expect(isDevLoginAllowed(req('::1'), { npm_lifecycle_event: 'dev', ALLOW_DEV_LOGIN: 'false' })).toBe(false)
  })
})
