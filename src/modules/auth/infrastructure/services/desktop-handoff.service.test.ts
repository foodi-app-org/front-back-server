import { DesktopHandoffService, HANDOFF_TTL_SECONDS } from './desktop-handoff.service'

const user = { userId: 'u1', idStore: 's1', authVersion: 3 }

describe('DesktopHandoffService', () => {
  let time = 1_000_000
  let seq = 0
  const service = () => new DesktopHandoffService(() => time, () => String(++seq).padStart(43, 'a'))

  beforeEach(() => { time = 1_000_000; seq = 0 })

  it('canjea el código una sola vez', () => {
    const svc = service()
    const { code, expiresInSeconds } = svc.issue(user)

    expect(expiresInSeconds).toBe(HANDOFF_TTL_SECONDS)
    expect(svc.redeem(code)).toEqual(user)
    expect(svc.redeem(code)).toBeNull()
  })

  it('vence a los 60 segundos', () => {
    const svc = service()
    const { code } = svc.issue(user)

    time += HANDOFF_TTL_SECONDS * 1000
    expect(svc.redeem(code)).toBeNull()
  })

  it('rechaza formatos inválidos y códigos desconocidos sin lanzar', () => {
    const svc = service()

    for (const value of [undefined, null, 42, '', 'corto', 'x'.repeat(44), `${'a'.repeat(42)}!`]) {
      expect(svc.redeem(value)).toBeNull()
    }
    expect(svc.redeem('z'.repeat(43))).toBeNull()
  })

  it('un código vencido o inválido tampoco sobrevive a un segundo intento', () => {
    const svc = service()
    const { code } = svc.issue(user)

    time += 61_000
    expect(svc.redeem(code)).toBeNull()
    time = 1_000_000
    expect(svc.redeem(code)).toBeNull()
  })

  it('limita los códigos activos por usuario descartando los más antiguos', () => {
    const svc = service()
    const codes = Array.from({ length: 6 }, () => { time += 1

 return svc.issue(user).code })

    expect(svc.redeem(codes[0])).toBeNull()
    expect(svc.redeem(codes[5])).toEqual(user)
  })

  it('no guarda el código en claro', () => {
    const svc = service()
    const { code } = svc.issue(user)
    const keys = [...(svc as unknown as { entries: Map<string, unknown> }).entries.keys()]

    expect(keys).not.toContain(code)
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/)
  })
})
