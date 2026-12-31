/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * V8: los límites de intentos se guardan en la base (SQLite real con
 * migraciones), no en la memoria del proceso.
 */
const sandbox = createTenantSandbox('rl-store', { id: 'rl-owner' })

jest.setTimeout(180_000)

/* eslint-disable @typescript-eslint/no-require-imports */
let RateLimiter: any
let DatabaseRateLimitStore: any
let table: () => any

beforeAll(async () => {
  await sandbox.setup()
  ;({ RateLimiter, DatabaseRateLimitStore } = require('@shared/infrastructure/security/rate-limiter'))
  const { SequelizeRateLimitHitModel } = require('@modules/auth/infrastructure/db/sequelize/models/sequelize-rate-limit-hit.model')

  table = () => SequelizeRateLimitHitModel.schema('public')
})

afterAll(() => sandbox.teardown())

describe('Límites de intentos persistentes (V8)', () => {
  it('sobreviven a un reinicio y se comparten entre servidores (instancias distintas, misma base)', async () => {
    const t = 1_000_000
    const serverA = new RateLimiter(() => t, new DatabaseRateLimitStore())

    for (let i = 0; i < 3; i++) expect((await serverA.consume('login:email:ana@x.co', 3, 60_000)).allowed).toBe(true)

    // "Reinicio" u otro servidor: instancia nueva, sin memoria compartida.
    const serverB = new RateLimiter(() => t + 1000, new DatabaseRateLimitStore())
    const blocked = await serverB.consume('login:email:ana@x.co', 3, 60_000)

    expect(blocked.allowed).toBe(false)
    expect(blocked.retryAfterSeconds).toBe(59)

    // Pasada la ventana vuelve a permitir.
    const later = new RateLimiter(() => t + 60_001, new DatabaseRateLimitStore())

    expect((await later.consume('login:email:ana@x.co', 3, 60_000)).allowed).toBe(true)
  })

  it('una ráfaga simultánea no supera el tope: ni en un servidor ni entre dos', async () => {
    const allowed = async (key: string, servers: any[]): Promise<number> =>
      (await Promise.all(Array.from({ length: 30 }, async (_, i) => await servers[i % servers.length].consume(key, 5, 60_000)))).filter(result => result.allowed).length
    const server = () => new RateLimiter(() => 1_500_000, new DatabaseRateLimitStore())

    expect(await allowed('burst:one', [server()])).toBe(5)
    const { createHash } = require('node:crypto')
    const two = await allowed('burst:two', [server(), server(), server()])

    expect(two).toBeLessThanOrEqual(5)
    // Con tres servidores, cada uno con un intento a la vez, los tres primeros siempre caben.
    expect(two).toBeGreaterThanOrEqual(3)
    // Lo rechazado no deja filas: el siguiente intento cuenta solo los permitidos.
    expect(await table().count({ where: { key: createHash('sha256').update('burst:two').digest('hex') } })).toBe(two)
  })

  it('si solo fallan el recuento o la devolución del cupo, el intento no se cuenta otra vez en memoria', async () => {
    const limiter = new RateLimiter(() => 1_700_000, new DatabaseRateLimitStore())
    const real = table()

    await limiter.consume('recount', 3, 60_000)
    const { SequelizeRateLimitHitModel } = require('@modules/auth/infrastructure/db/sequelize/models/sequelize-rate-limit-hit.model')
    const schema = jest.spyOn(SequelizeRateLimitHitModel, 'schema')
    let reads = 0

    try {
      schema.mockReturnValue({
        findAll: async (options: any) => { if (++reads === 2) throw new Error('SQLITE_BUSY')

 return await real.findAll(options) },
        create: async (row: any) => await real.create(row)
      } as any)
      // Queda uno: cuenta el anterior de la base. En memoria quedarían dos.
      expect(await limiter.consume('recount', 3, 60_000)).toMatchObject({ allowed: true, remaining: 1 })

      // Otro servidor llena el cupo entre la lectura y la inserción, y además falla el borrado.
      schema.mockReturnValue({
        findAll: async (options: any) => await real.findAll(options),
        create: async (row: any) => { await real.create(row)

 return await real.create(row) },
        destroy: async () => { throw new Error('SQLITE_BUSY') }
      } as any)
      expect((await limiter.consume('give-back', 1, 60_000)).allowed).toBe(false)
    } finally { schema.mockRestore() }
  })

  it('una base que no responde no deja la clave bloqueada: sigue en memoria, con su tope', async () => {
    const { SequelizeRateLimitHitModel } = require('@modules/auth/infrastructure/db/sequelize/models/sequelize-rate-limit-hit.model')
    const limiter = new RateLimiter(() => 1_800_000, new DatabaseRateLimitStore())
    const schema = jest.spyOn(SequelizeRateLimitHitModel, 'schema').mockReturnValue({ findAll: async () => await new Promise(() => undefined) } as any)

    jest.useFakeTimers()
    try {
      const burst = Promise.all(Array.from({ length: 4 }, async () => await limiter.consume('hung', 2, 60_000)))

      await jest.advanceTimersByTimeAsync(5_000)
      expect((await burst).filter(result => result.allowed)).toHaveLength(2)
    } finally { jest.useRealTimers(); schema.mockRestore() }
    // La base vuelve: la clave se atiende enseguida.
    expect((await limiter.consume('hung', 2, 60_000)).allowed).toBe(true)
  })

  it('una base lenta no deja pasar una ráfaga por memoria: la espera en cola no cuenta para el plazo', async () => {
    const { SequelizeRateLimitHitModel } = require('@modules/auth/infrastructure/db/sequelize/models/sequelize-rate-limit-hit.model')
    const { Op } = require('sequelize')
    const rows: Array<{ id: number, at: Date }> = []
    const schema = jest.spyOn(SequelizeRateLimitHitModel, 'schema').mockReturnValue({
      findAll: async ({ where }: any) => await new Promise(resolve => {
        const except = where.id?.[Op.ne]

        setTimeout(() => { resolve(rows.filter(row => row.id !== except)) }, 600)
      }),
      create: async ({ at }: { at: Date }) => { const row = { id: rows.length + 1, at }

 rows.push(row)

 return row }
    } as any)

    jest.useFakeTimers()
    try {
      const limiter = new RateLimiter(() => 1_900_000, new DatabaseRateLimitStore())
      const burst = Promise.all(Array.from({ length: 30 }, async () => await limiter.consume('slow', 5, 60_000)))

      await jest.advanceTimersByTimeAsync(60_000)
      expect((await burst).filter(result => result.allowed)).toHaveLength(5)
    } finally { jest.useRealTimers(); schema.mockRestore() }
  })

  it('cada clave es independiente', async () => {
    const limiter = new RateLimiter(() => 2_000_000, new DatabaseRateLimitStore())

    expect((await limiter.consume('k:uno', 1, 60_000)).allowed).toBe(true)
    expect((await limiter.consume('k:uno', 1, 60_000)).allowed).toBe(false)
    expect((await limiter.consume('k:dos', 1, 60_000)).allowed).toBe(true)
  })

  it('no guarda correos ni IPs en claro (solo un hash) y los intentos bloqueados no suman filas', async () => {
    const limiter = new RateLimiter(() => 3_000_000, new DatabaseRateLimitStore())

    await limiter.consume('login:email:privado@x.co', 1, 60_000)
    await limiter.consume('login:email:privado@x.co', 1, 60_000) // bloqueado
    await limiter.consume('login:email:privado@x.co', 1, 60_000) // bloqueado

    const rows = await table().findAll({ raw: true })

    expect(rows.some((row: { key: string }) => row.key.includes('privado') || row.key.includes('@'))).toBe(false)
    expect(rows.every((row: { key: string }) => /^[a-f0-9]{64}$/.test(row.key))).toBe(true)
    const { createHash } = require('node:crypto')
    const hashed = createHash('sha256').update('login:email:privado@x.co').digest('hex')

    expect(await table().count({ where: { key: hashed } })).toBe(1)
  })

  it('borra solo los intentos de más de un día (limpieza periódica)', async () => {
    const now = 10_000_000_000

    await table().create({ key: 'a'.repeat(64), at: new Date(now - 25 * 3600_000) }) // viejo
    await table().create({ key: 'b'.repeat(64), at: new Date(now - 3600_000) }) // reciente
    const store = new DatabaseRateLimitStore()
    const limiter = new RateLimiter(() => now, store)

    // La limpieza corre cada 500 intentos registrados.
    for (let i = 0; i < 500; i++) await limiter.consume(`purge:${i}`, 1, 60_000)

    expect(await table().count({ where: { key: 'a'.repeat(64) } })).toBe(0)
    expect(await table().count({ where: { key: 'b'.repeat(64) } })).toBe(1)
  })
})
