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
