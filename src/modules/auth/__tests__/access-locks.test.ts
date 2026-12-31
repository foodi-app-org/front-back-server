import { MemoryRateLimitStore, RateLimiter } from '../../../shared/infrastructure/security/rate-limiter'
import { RECOVERY_SEND_LIMITS } from '../application/use-cases/whatsapp-password-recovery.use-case'
import {
 clearAccessLocks, LOGIN_EMAIL_LIMIT, readAccessLocks
} from '../infrastructure/services/access-locks'

describe('readAccessLocks', () => {
  const T0 = Date.parse('2026-12-02T10:00:00Z')
  const setup = () => {
    let now = T0
    const limiter = new RateLimiter(() => now, new MemoryRateLimitStore())
    const fill = async (key: string, limit: number, windowMs: number) => { for (let i = 0; i < limit; i++) await limiter.consume(key, limit, windowMs) }

    return { limiter, fill, clock: () => now, advance: (ms: number) => { now += ms } }
  }

  it('sin intentos no hay bloqueos', async () => {
    const { limiter, clock } = setup()

    expect(await readAccessLocks('ana@x.co', '3001234567', limiter, clock)).toEqual([])
  })

  it('códigos de recuperación: el número se normaliza y el correo ignora mayúsculas', async () => {
    const { limiter, fill, clock } = setup()
    const phoneRule = RECOVERY_SEND_LIMITS.find(rule => rule.of === 'phone')!

    await fill(`${phoneRule.name}:573001234567`, phoneRule.limit, phoneRule.windowMs)
    expect(await readAccessLocks(' ANA@x.co ', '+57 300 123 4567', limiter, clock))
      .toEqual([{ reason: 'RECOVERY_CODES', retryAt: new Date(T0 + phoneRule.windowMs) }])
  })

  it('contraseña y recuperación a la vez; por motivo gana la hora de fin más lejana', async () => {
    const { limiter, fill, clock } = setup()

    await fill('login:email:ana@x.co', LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs)
    for (const rule of RECOVERY_SEND_LIMITS.filter(rule => rule.of === 'email')) await fill(`${rule.name}:ana@x.co`, rule.limit, rule.windowMs)
    const day = RECOVERY_SEND_LIMITS.find(rule => rule.name === 'recovery-send-day:email')!
    const locks = await readAccessLocks('ana@x.co', null, limiter, clock)

    expect(locks).toEqual(expect.arrayContaining([
      { reason: 'PASSWORD_ATTEMPTS', retryAt: new Date(T0 + LOGIN_EMAIL_LIMIT.windowMs) },
      { reason: 'RECOVERY_CODES', retryAt: new Date(T0 + day.windowMs) }
    ]))
    expect(locks).toHaveLength(2)
  })

  it('clearAccessLocks quita todos los contadores de la cuenta', async () => {
    const { limiter, fill, clock } = setup()

    await fill('login:email:ana@x.co', LOGIN_EMAIL_LIMIT.limit, LOGIN_EMAIL_LIMIT.windowMs)
    await clearAccessLocks('ana@x.co', '3001234567', limiter)
    expect(await readAccessLocks('ana@x.co', '3001234567', limiter, clock)).toEqual([])
  })
})
