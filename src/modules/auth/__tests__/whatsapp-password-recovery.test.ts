import {
  maskPhone,
  normalizeRecoveryPhone,
  RECOVERY_MAX_ATTEMPTS,
  WhatsappPasswordRecoveryUseCase
} from '../application/use-cases/whatsapp-password-recovery.use-case'
import type { AccountRepository } from '../domain/repositories/account.repository'
import type {
  RecoveryCandidate,
  RecoveryChallengeRecord,
  RecoveryChallengeRepository,
  RecoveryDirectoryPort
} from '../domain/repositories/password-recovery.repository'

const ACCOUNT = { id: 'user-1', name: 'Ana', email: 'ana@test.co', password: 'hash' }
const PHONE = '573001234567'

class MemoryChallenges implements RecoveryChallengeRepository {
  rows: Array<RecoveryChallengeRecord & { challengeHash: string }> = []

  async create (input: Parameters<RecoveryChallengeRepository['create']>[0]): Promise<void> {
    this.rows.filter(row => row.userId === input.userId && !row.consumedAt).forEach(row => { row.consumedAt = new Date() })
    this.rows.push({ id: `c${this.rows.length}`, attempts: 0, consumedAt: null, ...input })
  }

  async findByHash (hash: string) { return this.rows.find(row => row.challengeHash === hash) ?? null }

  /** Same contract as the conditional UPDATE: yields to other callers before checking. */
  async reserveAttempt (id: string, max: number) {
    await Promise.resolve()
    const row = this.rows.find(item => item.id === id)

    if (!row || row.consumedAt || row.attempts >= max) return null
    row.attempts += 1

    return row.attempts
  }

  async lock (id: string, now: Date) {
    const row = this.rows.find(item => item.id === id)!

    if (!row.consumedAt) row.consumedAt = now
  }

  consumeResult: boolean | null = null

  async consume (id: string, now: Date) {
    if (this.consumeResult !== null) return this.consumeResult
    const row = this.rows.find(item => item.id === id)

    if (!row || row.consumedAt || row.expiresAt <= now) return false
    row.consumedAt = now

    return true
  }

  issued: Array<{ userId: string, expiresAt: Date, provesEmail?: boolean }> = []

  /** The number stopped being valid for the account after the code was sent. */
  phoneIsCurrent = true

  async redeem ({ challenge, now, reset }: Parameters<RecoveryChallengeRepository['redeem']>[0]) {
    if (!(await this.consume(challenge.id, now)) || !this.phoneIsCurrent) return false
    this.issued.push({ userId: challenge.userId, ...reset })

    return true
  }
}

type SendResult = 'SENT' | 'NO_SENDER' | 'RATE_LIMITED' | 'FAILED'
const setup = (candidates: RecoveryCandidate[], sendResult: SendResult | ((idStore: string) => SendResult) = 'SENT') => {
  const sent: Array<{ idStore: string, phone: string, text: string }> = []
  const accounts = { findByEmail: async (email: string) => email === ACCOUNT.email ? ACCOUNT : null } as unknown as AccountRepository
  const directory = {
    candidates: jest.fn(async (_input: { userId: string, email: string }) => candidates),
    send: async (idStore: string, phone: string, text: string) => {
      sent.push({ idStore, phone, text })

      return typeof sendResult === 'function' ? sendResult(idStore) : sendResult
    }
  } satisfies RecoveryDirectoryPort
  const challenges = new MemoryChallenges()
  const { issued } = challenges
  let now = new Date('2026-12-02T10:00:00Z')
  const audit = { record: jest.fn(async () => undefined) }
  // In-memory sliding window, same contract as the real limiter.
  const hits = new Map<string, number[]>()
  const throttle = async (key: string, limit: number, windowMs: number) => {
    const recent = (hits.get(key) ?? []).filter(at => at > now.getTime() - windowMs)

    if (recent.length >= limit) {
      hits.set(key, recent)

      return { allowed: false, remaining: 0, retryAfterSeconds: Math.ceil((recent[0] + windowMs - now.getTime()) / 1000) }
    }
    hits.set(key, [...recent, now.getTime()])

    return { allowed: true, remaining: limit - recent.length - 1, retryAfterSeconds: 0 }
  }
  const useCase = new WhatsappPasswordRecoveryUseCase(accounts, directory, challenges, () => now, audit, throttle)

  return { useCase, sent, challenges, issued, audit, directory, advance: (ms: number) => { now = new Date(now.getTime() + ms) } }
}
const active = (overrides: Partial<RecoveryCandidate> = {}): RecoveryCandidate =>
  ({ idStore: 'store-1', storeName: 'Remo comidas', phone: PHONE, relation: 'ACTIVE', ...overrides })
const codeFrom = (text: string): string => /\*(\d{6})\*/.exec(text)![1]

describe('WhatsappPasswordRecoveryUseCase', () => {
  it('normaliza números colombianos y enmascara', () => {
    expect(normalizeRecoveryPhone('300 123 4567')).toBe(PHONE)
    expect(normalizeRecoveryPhone('+57 300-123-4567')).toBe(PHONE)
    expect(normalizeRecoveryPhone('12')).toBeNull()
    expect(maskPhone(PHONE)).toBe('+57 ••• 4567')
  })

  it('correo desconocido o número distinto: misma respuesta y no envía nada', async () => {
    const { useCase, sent, directory } = setup([active()])

    expect(await useCase.start({ email: 'otro@test.co', phone: PHONE })).toEqual({ status: 'NOT_MATCHED' })
    // Same work as a known e-mail (timing): the directory is queried anyway, with an id that matches nothing.
    expect(directory.candidates).toHaveBeenCalledTimes(1)
    // Pending invitations of an unknown address are not read (the lookup gets an e-mail that matches nothing).
    expect(directory.candidates.mock.calls[0][0].email).toBe('')
    expect(directory.candidates.mock.calls[0][0].userId).not.toBe(ACCOUNT.id)
    expect(await useCase.start({ email: ACCOUNT.email, phone: '573009999999' })).toEqual({ status: 'NOT_MATCHED' })
    expect(sent).toHaveLength(0)
  })

  it('empleado activo: envía el código desde el WhatsApp del comercio y lo verifica', async () => {
    const { useCase, sent, issued, audit } = setup([active()])
    const started = await useCase.start({ email: ' ANA@test.co ', phone: '3001234567' })

    expect(started).toMatchObject({ status: 'CODE_SENT', maskedPhone: '+57 ••• 4567', storeName: 'Remo comidas' })
    expect(sent[0]).toMatchObject({ idStore: 'store-1', phone: PHONE })

    const challenge = (started as { challenge: string }).challenge
    const verified = await useCase.verify({ challenge, code: codeFrom(sent[0].text) })

    expect(verified.status).toBe('VERIFIED')
    expect(issued[0].userId).toBe(ACCOUNT.id)
    // The WhatsApp code does not prove the e-mail.
    expect(issued[0].provesEmail).toBe(false)
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'PASSWORD_RESET_VERIFIED' }))

    // Single use.
    expect(await useCase.verify({ challenge, code: codeFrom(sent[0].text) })).toEqual({ status: 'EXPIRED' })
  })

  it('cuenta sin números para recuperar (posee un comercio): NOT_MATCHED y ningún envío', async () => {
    const { useCase, sent } = setup([])

    expect(await useCase.start({ email: ACCOUNT.email, phone: PHONE })).toEqual({ status: 'NOT_MATCHED' })
    expect(sent).toHaveLength(0)
  })

  it.each([
    ['SUSPENDED'],
    ['REVOKED']
  ] as const)('estado %s: informa y no envía código', async relation => {
    const { useCase, sent } = setup([active({ relation })])

    expect(await useCase.start({ email: ACCOUNT.email, phone: PHONE })).toEqual({ status: relation, storeName: 'Remo comidas' })
    expect(sent).toHaveLength(0)
  })

  it('una invitación pendiente no revela la cuenta (cualquiera puede invitar con su número)', async () => {
    const { useCase, sent } = setup([active({ relation: 'INVITED' })])

    expect(await useCase.start({ email: ACCOUNT.email, phone: PHONE })).toEqual({ status: 'NOT_MATCHED' })
    expect(sent).toHaveLength(0)
    // Another matching relation still decides.
    const suspended = setup([active({ relation: 'INVITED' }), active({ idStore: 'store-2', storeName: 'Otro', relation: 'SUSPENDED' })])

    expect(await suspended.useCase.start({ email: ACCOUNT.email, phone: PHONE })).toEqual({ status: 'SUSPENDED', storeName: 'Otro' })
  })

  it('si un envío falla no intenta con otro comercio (sin doble mensaje); NO_SENDER sí pasa al siguiente', async () => {
    const failed = setup([active(), active({ idStore: 'store-2', storeName: 'Otro' })], 'FAILED')

    expect(await failed.useCase.start({ email: ACCOUNT.email, phone: PHONE })).toEqual({ status: 'SEND_FAILED', storeName: 'Remo comidas' })
    expect(failed.sent).toHaveLength(1)

    const noSender = setup([active(), active({ idStore: 'store-2', storeName: 'Otro' })], idStore => idStore === 'store-1' ? 'NO_SENDER' : 'SENT')

    expect(await noSender.useCase.start({ email: ACCOUNT.email, phone: PHONE })).toMatchObject({ status: 'CODE_SENT', storeName: 'Otro' })
  })

  it('si en otro comercio está activo con el mismo número, usa ese', async () => {
    const { useCase, sent } = setup([active({ relation: 'SUSPENDED' }), active({ idStore: 'store-2', storeName: 'Otro' })])

    expect(await useCase.start({ email: ACCOUNT.email, phone: PHONE })).toMatchObject({ status: 'CODE_SENT', storeName: 'Otro' })
    expect(sent[0].idStore).toBe('store-2')
  })

  it('sin WhatsApp del comercio vinculado: NO_SENDER; si el envío falla: SEND_FAILED', async () => {
    expect(await setup([active()], 'NO_SENDER').useCase.start({ email: ACCOUNT.email, phone: PHONE }))
      .toEqual({ status: 'NO_SENDER', storeName: 'Remo comidas' })
    expect(await setup([active()], 'FAILED').useCase.start({ email: ACCOUNT.email, phone: PHONE }))
      .toEqual({ status: 'SEND_FAILED', storeName: 'Remo comidas' })
  })

  it('bloquea tras los intentos máximos y vence a los 5 minutos', async () => {
    const { useCase, sent, advance } = setup([active()])
    const started = await useCase.start({ email: ACCOUNT.email, phone: PHONE }) as { challenge: string }
    const good = codeFrom(sent[0].text)
    const bad = good === '000000' ? '111111' : '000000'

    for (let i = 1; i < RECOVERY_MAX_ATTEMPTS; i++) {
      expect(await useCase.verify({ challenge: started.challenge, code: bad })).toEqual({ status: 'INVALID_CODE', attemptsLeft: RECOVERY_MAX_ATTEMPTS - i })
    }
    expect(await useCase.verify({ challenge: started.challenge, code: bad })).toEqual({ status: 'LOCKED' })
    expect(await useCase.verify({ challenge: started.challenge, code: good })).toEqual({ status: 'LOCKED' })

    const again = await useCase.start({ email: ACCOUNT.email, phone: PHONE }) as { challenge: string }

    advance(5 * 60_000 + 1)
    expect(await useCase.verify({ challenge: again.challenge, code: codeFrom(sent[1].text) })).toEqual({ status: 'EXPIRED' })
  })

  it('cupo del número agotado: no hubo envío, pasa al siguiente comercio; si no queda ninguno responde RATE_LIMITED', async () => {
    const next = setup([active(), active({ idStore: 'store-2', storeName: 'Otro' })], idStore => idStore === 'store-1' ? 'RATE_LIMITED' : 'SENT')

    expect(await next.useCase.start({ email: ACCOUNT.email, phone: PHONE })).toMatchObject({ status: 'CODE_SENT', storeName: 'Otro' })

    const none = setup([active()], 'RATE_LIMITED')

    expect(await none.useCase.start({ email: ACCOUNT.email, phone: PHONE })).toEqual({ status: 'RATE_LIMITED', storeName: 'Remo comidas' })
    expect(none.challenges.rows).toHaveLength(0)
  })

  it('ráfaga concurrente de códigos erróneos: como mucho RECOVERY_MAX_ATTEMPTS evaluados', async () => {
    const { useCase, sent, challenges } = setup([active()])
    const started = await useCase.start({ email: ACCOUNT.email, phone: PHONE }) as { challenge: string }
    const good = codeFrom(sent[0].text)
    const bad = good === '000000' ? '111111' : '000000'
    const results = await Promise.all(Array.from({ length: 12 }, async () => await useCase.verify({ challenge: started.challenge, code: bad })))

    expect(results.filter(result => result.status === 'INVALID_CODE')).toHaveLength(RECOVERY_MAX_ATTEMPTS - 1)
    expect(results.filter(result => result.status === 'LOCKED')).toHaveLength(12 - (RECOVERY_MAX_ATTEMPTS - 1))
    expect(challenges.rows[0].attempts).toBe(RECOVERY_MAX_ATTEMPTS)
    expect(await useCase.verify({ challenge: started.challenge, code: good })).toEqual({ status: 'LOCKED' })
  })

  it('desafío vencido: EXPIRED sin consumir ni emitir token', async () => {
    const { useCase, sent, challenges, issued, advance } = setup([active()])
    const started = await useCase.start({ email: ACCOUNT.email, phone: PHONE }) as { challenge: string }
    const consume = jest.spyOn(challenges, 'consume')

    advance(5 * 60_000 + 1)
    expect(await useCase.verify({ challenge: started.challenge, code: codeFrom(sent[0].text) })).toEqual({ status: 'EXPIRED' })
    expect(consume).not.toHaveBeenCalled()
    expect(issued).toHaveLength(0)
  })

  it('si otro consumió el desafío en paralelo (consume() → false): EXPIRED sin token', async () => {
    const { useCase, sent, challenges, issued, audit } = setup([active()])
    const started = await useCase.start({ email: ACCOUNT.email, phone: PHONE }) as { challenge: string }

    challenges.consumeResult = false
    expect(await useCase.verify({ challenge: started.challenge, code: codeFrom(sent[0].text) })).toEqual({ status: 'EXPIRED' })
    expect(issued).toHaveLength(0)
    expect(audit.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'PASSWORD_RESET_VERIFIED' }))
  })

  it('si el número dejó de ser vigente: EXPIRED sin token ni motivo', async () => {
    const { useCase, sent, challenges, issued, audit } = setup([active()])
    const started = await useCase.start({ email: ACCOUNT.email, phone: PHONE }) as { challenge: string }

    challenges.phoneIsCurrent = false
    expect(await useCase.verify({ challenge: started.challenge, code: codeFrom(sent[0].text) })).toEqual({ status: 'EXPIRED' })
    expect(issued).toHaveLength(0)
    expect(audit.record).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'PASSWORD_RESET_VERIFIED' }))
  })

  it('un código nuevo invalida el anterior', async () => {
    const { useCase, sent } = setup([active()])
    const first = await useCase.start({ email: ACCOUNT.email, phone: PHONE }) as { challenge: string }

    await useCase.start({ email: ACCOUNT.email, phone: PHONE })
    expect(await useCase.verify({ challenge: first.challenge, code: codeFrom(sent[0].text) })).toEqual({ status: 'EXPIRED' })
  })

  describe('límites por cuenta y número (solo cuentan envíos)', () => {
    it('un número mal escrito no consume el límite', async () => {
      const { useCase, sent } = setup([active()])

      for (let i = 0; i < 10; i++) {
        expect(await useCase.start({ email: ACCOUNT.email, phone: '573009999999' })).toEqual({ status: 'NOT_MATCHED' })
      }
      expect((await useCase.start({ email: ACCOUNT.email, phone: PHONE })).status).toBe('CODE_SENT')
      expect(sent).toHaveLength(1)
    })

    it('4 envíos por hora; el 5.º no envía nada (el número con o sin indicativo cuenta igual)', async () => {
      const { useCase, sent, advance } = setup([active()])

      for (const [i, phone] of ['3001234567', '573001234567', '+57 300 123 4567', '300-123-4567'].entries()) {
        expect(await useCase.start({ email: ACCOUNT.email, phone })).toMatchObject({ status: 'CODE_SENT', sendsLeft: 3 - i, attemptsLeft: 5 })
      }
      expect(await useCase.start({ email: ACCOUNT.email, phone: PHONE })).toEqual({ status: 'TOO_MANY_REQUESTS', retryAfterMinutes: 60 })
      expect(sent).toHaveLength(4)
      advance(61 * 60_000)
      expect((await useCase.start({ email: ACCOUNT.email, phone: PHONE })).status).toBe('CODE_SENT')
    })

    it('tope diario: no más de 8 códigos en 24 h aunque pase la ventana horaria', async () => {
      const { useCase, sent, advance } = setup([active()])

      for (let hour = 0; hour < 2; hour++) {
        for (let i = 0; i < 4; i++) expect((await useCase.start({ email: ACCOUNT.email, phone: PHONE })).status).toBe('CODE_SENT')
        advance(61 * 60_000)
      }
      expect(await useCase.start({ email: ACCOUNT.email, phone: PHONE })).toMatchObject({ status: 'TOO_MANY_REQUESTS' })
      expect(sent).toHaveLength(8)
    })
  })
})
