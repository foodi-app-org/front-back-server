/** @jest-environment node */
import { RateLimiter, rateLimit } from './rate-limiter'

describe('RateLimiter', () => {
  it('bloquea al superar el límite y libera al correr la ventana', () => {
    let t = 0
    const limiter = new RateLimiter(() => t)
    for (let i = 0; i < 3; i++) expect(limiter.consume('k', 3, 1000).allowed).toBe(true)
    const blocked = limiter.consume('k', 3, 1000)
    expect(blocked).toMatchObject({ allowed: false })
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0)
    t = 1001
    expect(limiter.consume('k', 3, 1000).allowed).toBe(true)
    expect(limiter.consume('otra', 3, 1000).allowed).toBe(true)
  })

  it('el middleware responde 429 con Retry-After por IP o por correo', () => {
    const limiter = new RateLimiter()
    const middleware = rateLimit([{ name: 'test:email', limit: 1, windowMs: 60_000, key: req => (req.body as { email?: string }).email ?? null }], limiter)
    const res = { headers: {} as Record<string, string>, code: 200, setHeader (k: string, v: string) { this.headers[k] = v }, status (c: number) { this.code = c; return this }, json () { return this } }
    const next = jest.fn()

    middleware({ body: { email: 'a@b.co' } } as never, res as never, next)
    middleware({ body: { email: 'a@b.co' } } as never, res as never, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(res.code).toBe(429)
    expect(res.headers['Retry-After']).toBeDefined()
  })
})
