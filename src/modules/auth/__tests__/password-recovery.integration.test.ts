/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Recuperación por WhatsApp contra la base (SQLite real con migraciones):
 * desafíos (uso único, intentos atómicos, purga), tokens de restablecimiento
 * que no prueban el correo y cupo de envíos por comercio.
 */
const STORE = 'recovery-store'
const sandbox = createTenantSandbox(STORE, { id: 'recovery-owner' })
jest.setTimeout(180_000)

/* eslint-disable @typescript-eslint/no-require-imports */
let m: Record<string, any>

const challengeInput = (userId: string, hash: string, expiresAt: Date) => ({
  challengeHash: hash,
  userId,
  idStore: STORE,
  phone: '573001234567',
  codeHash: 'c'.repeat(64),
  expiresAt,
  requestIp: null
})

beforeAll(async () => {
  await sandbox.setup()
  const { models } = sandbox.db
  m = {
    models,
    challenges: new (require('@modules/auth/infrastructure/repositories/sequelize-password-recovery.repository').SequelizePasswordRecoveryRepository)(),
    resets: new (require('@modules/auth/infrastructure/repositories/sequelize-password-reset.repository').SequelizePasswordResetRepository)(),
    security: new (require('@modules/auth/infrastructure/repositories/sequelize-user-security.repository').SequelizeUserSecurityRepository)(),
    model: () => require('@modules/auth/infrastructure/db/sequelize/models/sequelize-password-recovery.model').SequelizePasswordRecoveryChallengeModel.schema('public'),
    directory: require('@modules/auth/infrastructure/services/password-recovery-directory'),
    sessions: require('@modules/whatsapp_sessions/infrastructure/db/sequelize/models/sequelize-whatsapp-session.model').SequelizeWhatsappSessionModel,
    RateLimiter: require('@shared/infrastructure/security/rate-limiter').RateLimiter
  }
  for (const id of ['rec-a', 'rec-b', 'rec-c', 'rec-d', 'rec-e']) {
    await models.User.schema('public').create({ id, email: `${id}@test.local`, name: id })
  }
})

afterAll(() => sandbox.teardown())

describe('Repositorio de desafíos', () => {
  it('intentos atómicos: una ráfaga concurrente reserva como mucho el máximo', async () => {
    await m.challenges.create(challengeInput('rec-a', 'a'.repeat(64), new Date(Date.now() + 300_000)))
    const row = await m.challenges.findByHash('a'.repeat(64))
    const reserved = await Promise.all(Array.from({ length: 12 }, async () => await m.challenges.reserveAttempt(row.id, 5)))
    expect(reserved.filter((value: number | null) => value !== null).sort()).toEqual([1, 2, 3, 4, 5])
    expect((await m.challenges.findByHash('a'.repeat(64))).attempts).toBe(5)

    await m.challenges.lock(row.id, new Date())
    expect(await m.challenges.reserveAttempt(row.id, 10)).toBeNull()
  })

  it('consume() es de un solo uso aun en paralelo, y no consume vencidos', async () => {
    await m.challenges.create(challengeInput('rec-b', 'b'.repeat(64), new Date(Date.now() + 300_000)))
    const row = await m.challenges.findByHash('b'.repeat(64))
    const results = await Promise.all([1, 2, 3, 4].map(async () => await m.challenges.consume(row.id, new Date())))
    expect(results.filter(Boolean)).toHaveLength(1)

    await m.challenges.create(challengeInput('rec-b', 'd'.repeat(64), new Date(Date.now() - 1000)))
    const expired = await m.challenges.findByHash('d'.repeat(64))
    expect(await m.challenges.consume(expired.id, new Date())).toBe(false)
  })

  it('create() purga los desafíos vencidos hace más de 24 h', async () => {
    await m.model().create({ ...challengeInput('rec-c', 'e'.repeat(64), new Date(Date.now() - 25 * 3600_000)), attempts: 0 })
    await m.model().create({ ...challengeInput('rec-c', 'f'.repeat(64), new Date(Date.now() - 3600_000)), attempts: 0 })
    expect(await m.challenges.findByHash('e'.repeat(64))).not.toBeNull()
    await m.challenges.create(challengeInput('rec-d', '1'.repeat(64), new Date(Date.now() + 300_000)))
    expect(await m.challenges.findByHash('e'.repeat(64))).toBeNull()
    expect(await m.challenges.findByHash('f'.repeat(64))).not.toBeNull()
  })
})

describe('Token de restablecimiento emitido por WhatsApp', () => {
  it('cambia la contraseña sin marcar el correo como verificado; el enlace por correo sí lo marca', async () => {
    const now = new Date()
    await m.resets.issue({ userId: 'rec-e', tokenHash: '2'.repeat(64), expiresAt: new Date(now.getTime() + 600_000), requestIp: null, provesEmail: false })
    expect(await m.resets.consumeAndReset({ tokenHash: '2'.repeat(64), passwordHash: 'h:x', now })).toMatchObject({ userId: 'rec-e' })
    const afterWhatsapp = await m.security.get('rec-e')
    expect(afterWhatsapp.passwordSetAt).toBeTruthy()
    expect(afterWhatsapp.emailVerifiedAt).toBeNull()

    await m.resets.issue({ userId: 'rec-e', tokenHash: '3'.repeat(64), expiresAt: new Date(now.getTime() + 600_000), requestIp: null })
    await m.resets.consumeAndReset({ tokenHash: '3'.repeat(64), passwordHash: 'h:y', now })
    expect((await m.security.get('rec-e')).emailVerifiedAt).toBeTruthy()
  })
})

describe('Números del dueño', () => {
  it('solo el teléfono del perfil habilita la recuperación; el del comercio (editable con permiso de ajustes) no', async () => {
    await m.models.Store.schema('public').update({ storePhone: '3005556666' }, { where: { idStore: STORE } })
    await m.models.User.schema('public').update({ uPhoNum: null }, { where: { id: 'recovery-owner' } })
    const directory = new m.directory.SequelizeRecoveryDirectory(() => ({}))
    expect(await directory.candidates({ userId: 'recovery-owner', email: 'x@test.local' })).toEqual([])

    await m.models.User.schema('public').update({ uPhoNum: '3001112222' }, { where: { id: 'recovery-owner' } })
    const candidates = await directory.candidates({ userId: 'recovery-owner', email: 'x@test.local' })
    expect(candidates).toEqual([expect.objectContaining({ idStore: STORE, phone: '573001112222', relation: 'OWNER' })])
  })
})

describe('Cupo de envíos del número del comercio', () => {
  it('pasado el cupo por hora no envía más desde ese comercio', async () => {
    const spy = jest.spyOn(m.sessions, 'schema').mockReturnValue({ findOne: async () => ({ remoteSessionId: 'remote-1' }) })
    const sends: string[] = []
    const gateway = {
      status: async () => ({ status: 'ready' }),
      send: async (_id: string, phone: string) => { sends.push(phone); return { ok: true } }
    }
    const directory = new m.directory.SequelizeRecoveryDirectory(() => gateway, new m.RateLimiter())
    for (let i = 0; i < m.directory.SENDER_LIMIT_PER_HOUR; i++) {
      expect(await directory.send(STORE, '573001234567', 'hola')).toBe('SENT')
    }
    expect(await directory.send(STORE, '573001234567', 'hola')).toBe('RATE_LIMITED')
    expect(sends).toHaveLength(m.directory.SENDER_LIMIT_PER_HOUR)
    spy.mockRestore()
  })
})
