/** @jest-environment node */
import { refreshCookieSecurity, setRefreshCookie } from '../cookies/refresh-token.cookie'

describe('Cookie de renovación en un POS por http', () => {
  it('auto: por http NO es solo-HTTPS (si lo fuera, el navegador la descartaría)', () => {
    expect(refreshCookieSecurity({ secure: false, headers: {} }, undefined)).toEqual({ secure: false, sameSite: 'lax' })
  })

  it('auto: por https directo o detrás de un proxy (X-Forwarded-Proto) sí es solo-HTTPS', () => {
    expect(refreshCookieSecurity({ secure: true, headers: {} }, 'auto')).toEqual({ secure: true, sameSite: 'none' })
    expect(refreshCookieSecurity({ headers: { 'x-forwarded-proto': 'https, http' } }, 'auto')).toEqual({ secure: true, sameSite: 'none' })
  })

  it('COOKIE_SECURE=true|false fuerza el valor', () => {
    expect(refreshCookieSecurity({ headers: {} }, 'true').secure).toBe(true)
    expect(refreshCookieSecurity({ secure: true, headers: {} }, 'false').secure).toBe(false)
  })

  it('setRefreshCookie usa la petición real: por http queda HttpOnly, lax y no solo-HTTPS, aun en producción', () => {
    const previous = process.env.NODE_ENV

    process.env.NODE_ENV = 'production'
    try {
      const cookie = jest.fn()

      setRefreshCookie({ req: { secure: false, headers: {} }, cookie } as never, 'rt-token', 60)
      expect(cookie).toHaveBeenCalledWith('rt', 'rt-token', expect.objectContaining({ httpOnly: true, secure: false, sameSite: 'lax', path: '/api/auth', maxAge: 60_000 }))
    } finally {
      process.env.NODE_ENV = previous
    }
  })
})
