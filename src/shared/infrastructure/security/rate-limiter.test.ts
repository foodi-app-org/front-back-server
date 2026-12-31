/** @jest-environment node */
import {
 rateLimit, RateLimiter, type RateLimitStore,rateLimitStoreMode
} from './rate-limiter'

describe('RateLimiter', () => {
  it('bloquea al superar el límite y libera al correr la ventana', async () => {
    let t = 0
    const limiter = new RateLimiter(() => t)

    for (let i = 0; i < 3; i++) expect((await limiter.consume('k', 3, 1000)).allowed).toBe(true)
    const blocked = await limiter.consume('k', 3, 1000)

    expect(blocked).toMatchObject({ allowed: false })
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0)
    t = 1001
    expect((await limiter.consume('k', 3, 1000)).allowed).toBe(true)
    expect((await limiter.consume('otra', 3, 1000)).allowed).toBe(true)
  })

  it('la ventana es deslizante: libera un cupo a medida que vence cada intento', async () => {
    let t = 0
    const limiter = new RateLimiter(() => t)

    await limiter.consume('k', 2, 1000) // t=0
    t = 600
    await limiter.consume('k', 2, 1000) // t=600
    t = 900
    expect(await limiter.consume('k', 2, 1000)).toMatchObject({ allowed: false, retryAfterSeconds: 1 })
    t = 1001 // venció el de t=0, sigue el de t=600
    expect((await limiter.consume('k', 2, 1000)).allowed).toBe(true)
    expect((await limiter.consume('k', 2, 1000)).allowed).toBe(false)
  })

  it('si el almacén (base de datos) falla, sigue limitando en memoria en vez de bloquear o dejar pasar todo', async () => {
    const broken: RateLimitStore = {
      hit: async () => { throw new Error('DB caída') },
      recent: async () => { throw new Error('DB caída') },
      clear: async () => { throw new Error('DB caída') }
    }
    const limiter = new RateLimiter(() => 0, broken)

    expect((await limiter.consume('k', 1, 1000)).allowed).toBe(true)
    expect((await limiter.consume('k', 1, 1000)).allowed).toBe(false)
  })

  it('el middleware responde 429 con Retry-After por IP o por correo', async () => {
    const limiter = new RateLimiter()
    const middleware = rateLimit([{ name: 'test:email', limit: 1, windowMs: 60_000, key: req => (req.body as { email?: string }).email ?? null }], limiter)
    const res = { headers: {} as Record<string, string>, code: 200, setHeader (k: string, v: string) { this.headers[k] = v }, status (c: number) { this.code = c

 return this }, json () { return this } }
    const next = jest.fn()

    await middleware({ body: { email: 'a@b.co' } } as never, res as never, next)
    await middleware({ body: { email: 'a@b.co' } } as never, res as never, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(res.code).toBe(429)
    expect(res.headers['Retry-After']).toBeDefined()
  })

  it('modo: base de datos al correr la app, memoria bajo Jest, y se puede forzar', () => {
    expect(rateLimitStoreMode({})).toBe('database')
    expect(rateLimitStoreMode({ JEST_WORKER_ID: '1' })).toBe('memory')
    expect(rateLimitStoreMode({ JEST_WORKER_ID: '1', RATE_LIMIT_STORE: 'database' })).toBe('database')
    expect(rateLimitStoreMode({ RATE_LIMIT_STORE: 'MEMORY' })).toBe('memory')
  })
})

describe('RateLimiter.peek / clear', () => {
  it('peek no registra intentos y dice cuándo se libera un cupo', async () => {
    let t = 0
    const limiter = new RateLimiter(() => t)

    expect(await limiter.peek('k', 2, 1000)).toEqual({ blocked: false, retryAfterSeconds: 0 })
    await limiter.consume('k', 2, 1000)
    t = 400
    await limiter.consume('k', 2, 1000)
    // peek repetido no consume
    expect(await limiter.peek('k', 2, 1000)).toEqual({ blocked: true, retryAfterSeconds: 1 })
    expect(await limiter.peek('k', 2, 1000)).toEqual({ blocked: true, retryAfterSeconds: 1 })
    t = 1001
    expect(await limiter.peek('k', 2, 1000)).toEqual({ blocked: false, retryAfterSeconds: 0 })
  })

  it('clear borra solo las claves indicadas', async () => {
    const limiter = new RateLimiter(() => 0)

    await limiter.consume('a', 1, 1000)
    await limiter.consume('b', 1, 1000)
    await limiter.clear(['a'])
    expect((await limiter.peek('a', 1, 1000)).blocked).toBe(false)
    expect((await limiter.peek('b', 1, 1000)).blocked).toBe(true)
  })
})
