import {
 decide, EXPIRES_MS, MAX_ATTEMPTS, outcomeOf, staleness
} from '../domain/notification-policy'

describe('política de avisos', () => {
  it.each([
    [true, true, 'SEND'], [true, false, 'NONE'], [false, true, 'NONE'], [false, false, 'NONE']
  ])('automático global=%s etapa=%s → %s', (automationEnabled, stageEnabled, action) => {
    expect(decide({ origin: 'AUTO', automationEnabled, stageEnabled, contactIssue: null }).action).toBe(action)
  })

  it('un aviso manual no depende de los interruptores, sí del contacto', () => {
    const off = { origin: 'MANUAL' as const, automationEnabled: false, stageEnabled: false }

    expect(decide({ ...off, contactIssue: null })).toEqual({ action: 'SEND' })
    expect(decide({ ...off, contactIssue: 'OPTED_OUT' })).toEqual({ action: 'SKIP', reason: 'OPTED_OUT' })
  })

  const base = { origin: 'AUTO' as const, automationEnabled: true, stageEnabled: true, stageId: 'a', currentStageId: 'a', orderClosed: false, ageMs: 0 }

  it.each([
    [{}, null],
    [{ currentStageId: 'b' }, 'MOVED'], [{ currentStageId: null }, 'MOVED'], [{ orderClosed: true }, 'ORDER_CLOSED'],
    [{ ageMs: EXPIRES_MS + 1 }, 'EXPIRED'], [{ automationEnabled: false }, 'SETTINGS_OFF'], [{ stageEnabled: false }, 'SETTINGS_OFF'],
    [{ origin: 'MANUAL' as const, automationEnabled: false }, null]
  ])('vigencia %j → %s', (change, reason) => {
    expect(staleness({ ...base, ...change })?.reason ?? null).toBe(reason)
  })

  it('solo reintenta lo que con certeza no salió, con espera creciente y tope', () => {
    expect(outcomeOf('SERVICE_UNAVAILABLE', 1)).toMatchObject({ status: 'PENDING', retryInMs: 30_000 })
    expect(outcomeOf('SESSION_NOT_READY', 2)).toMatchObject({ status: 'PENDING', retryInMs: 60_000 })
    expect(outcomeOf('SESSION_NOT_READY', MAX_ATTEMPTS)).toEqual({ status: 'FAILED', reason: 'NOT_CONNECTED' })
    for (const result of ['UNKNOWN', 'UNCONFIRMED'] as const) expect(outcomeOf(result, 1).status).toBe('UNCONFIRMED')
    for (const result of ['INVALID_PHONE', 'NUMBER_NOT_ON_WHATSAPP', 'INVALID_INPUT'] as const) expect(outcomeOf(result, 1).status).toBe('FAILED')
    expect(outcomeOf('OK', 1)).toEqual({ status: 'SENT', reason: null })
  })
})
