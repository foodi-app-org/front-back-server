import { type DispatchDeps, dispatchDue } from '../application/dispatch-notifications'
import { type DeliveryResult, passRetryMs } from '../domain/notification-policy'
import type {
 ClaimResult, OrderNotification, OrderNotificationsRepository
} from '../domain/order-notifications.ports'

const NOW = 1_000_000

type Item = { id: string, status: string, nextAttemptAtMs: number, createdAtMs: number, claim?: ClaimResult['kind'] }

/** Cola en memoria con las mismas reglas de `due`, `defer` y `close`; las del repositorio real se prueban aparte. */
const setup = (ids: string[], results: Partial<Record<string, ClaimResult['kind']>> = {}, sends: DeliveryResult[] = []) => {
  const items: Item[] = ids.map(id => ({ id, status: 'PENDING', nextAttemptAtMs: 0, createdAtMs: NOW, claim: results[id] }))
  const find = (id: string) => items.find(item => item.id === id)!
  const notification = (item: Item) => ({ id: item.id, pCodeRef: item.id }) as OrderNotification
  const repository = {
    sweep: async () => [],
    due: async (now: number, limit: number) => items.filter(item => item.status === 'PENDING' && item.nextAttemptAtMs <= now).slice(0, limit).map(notification),
    defer: jest.fn(async (id: string, at: number) => { if (find(id).status === 'PENDING') find(id).nextAttemptAtMs = at }),
    deferDue: jest.fn(async (now: number, retryMs: (ageMs: number) => number, _reason: string): Promise<string[]> => {
      const waiting = items.filter(item => item.status === 'PENDING' && item.nextAttemptAtMs <= now)
      const at = now + retryMs(now - Math.max(...waiting.map(item => item.createdAtMs)))

      for (const item of waiting) item.nextAttemptAtMs = at

      return []
    }),
    close: jest.fn(async (id: string, status: string) => { find(id).status = status }),
    claim: jest.fn(async (id: string): Promise<ClaimResult> => {
      const item = find(id)
      const kind = item.claim ?? 'SEND'

      if (kind === 'BUSY') return { kind }
      item.status = kind === 'SEND' ? 'SENDING' : 'OBSOLETE'

      return kind === 'SEND' ? { kind, phone: '57', message: id, attempts: 1, notification: notification(item) } : { kind, notification: notification(item) }
    }),
    complete: jest.fn(async (id: string, outcome: { status: string }) => { find(id).status = outcome.status; find(id).nextAttemptAtMs = NOW + 30_000

 return null })
  }
  const channel = { state: jest.fn<ReturnType<DispatchDeps['channel']['state']>, []>(async () => ({ state: 'CONNECTED', sessionId: 's' })), send: jest.fn(async () => sends.shift() ?? 'OK' as DeliveryResult) }
  const deps: DispatchDeps = {
    repository: repository as unknown as OrderNotificationsRepository, channel, isRefunded: async () => false, onChanged: () => undefined, now: () => NOW
  }

  return { items, find, repository, channel, deps }
}

describe('despacho de avisos', () => {
  it('función no incluida en el plan: cierra sin enviar', async () => {
    const { deps, channel, repository } = setup(['a', 'b'])

    channel.state.mockResolvedValue({ state: 'LOCKED', sessionId: null })
    await dispatchDue(deps)
    expect(repository.close.mock.calls.map(call => call.slice(0, 3))).toEqual([['a', 'SKIPPED', 'CHANNEL_LOCKED'], ['b', 'SKIPPED', 'CHANNEL_LOCKED']])
    expect(channel.send).not.toHaveBeenCalled()
  })

  it.each(['isRefunded', 'claim'])('un fallo de %s aplaza ese aviso y los demás salen', async where => {
    const { deps, channel, repository, find } = setup(['a', 'b'])
    const onError = jest.fn()
    const fail = async (id: string) => { if (id === 'a') throw new Error('dato corrupto') }

    if (where === 'isRefunded') deps.isRefunded = async id => { await fail(id)

 return false }
    else { const claim = repository.claim.getMockImplementation()!

 repository.claim.mockImplementation(async id => { await fail(id)

 return claim(id) }) }
    await dispatchDue({ ...deps, onError })
    expect(channel.send.mock.calls).toEqual([['s', '57', 'b']])
    expect(find('a')).toMatchObject({ status: 'PENDING', nextAttemptAtMs: NOW + 60_000 })
    expect(onError).toHaveBeenCalledWith('a', expect.any(Error))
  })

  it.each([[5_000, 3_000], [59_999, 3_000], [60_000, 10_000]])('sin canal, un aviso de %i ms vuelve a intentarse en %i ms', async (age, wait) => {
    const { deps, channel, repository, items, find } = setup(['a', 'b'])

    // El más reciente manda: uno viejo en la cola no lo retrasa.
    find('a').createdAtMs = NOW - 3_000_000
    find('b').createdAtMs = NOW - age
    channel.state.mockResolvedValue({ state: 'CONNECTING', sessionId: 's' })
    await dispatchDue(deps)
    expect(repository.deferDue).toHaveBeenCalledWith(NOW, expect.any(Function), 'NOT_CONNECTED')
    expect(items.map(item => item.nextAttemptAtMs)).toEqual([NOW + wait, NOW + wait])
    expect(channel.send).not.toHaveBeenCalled()
  })

  it('sin canal, anuncia los avisos cuyo motivo cambió', async () => {
    const { deps, channel, repository } = setup(['a', 'b'])
    const onChanged = jest.fn()

    channel.state.mockResolvedValue({ state: 'CONNECTING', sessionId: 's' })
    repository.deferDue.mockResolvedValue(['a'])
    await dispatchDue({ ...deps, onChanged })
    expect(onChanged).toHaveBeenLastCalledWith(['a'])
  })

  it('si falla guardar el resultado no se reenvía', async () => {
    const { deps, channel, repository, find } = setup(['a'])

    repository.complete.mockRejectedValue(new Error('disco lleno'))
    await dispatchDue(deps)
    expect(channel.send).toHaveBeenCalledTimes(1)
    expect(find('a').status).toBe('SENDING')
  })

  it('el fallo del canal interrumpe la pasada', async () => {
    const { deps, channel } = setup(['a'])

    channel.state.mockRejectedValue(new Error('base bloqueada'))
    await expect(dispatchDue(deps)).rejects.toThrow('base bloqueada')
  })

  it('un pedido con otro envío en curso espera sin ocupar la cola ni frenar a los demás', async () => {
    const { deps, channel, find } = setup(['a', 'b'], { a: 'BUSY' })

    await dispatchDue(deps)
    expect(find('a')).toMatchObject({ status: 'PENDING', nextAttemptAtMs: NOW + 30_000 })
    expect(channel.send).toHaveBeenCalledTimes(1)
  })

  it('al apagarse termina el envío en curso y no toma otro, tampoco si empezó durante las consultas', async () => {
    let stopped = false
    const first = setup(['a', 'b'])

    first.channel.send.mockImplementation(async () => { stopped = true

 return 'OK' })
    await dispatchDue({ ...first.deps, stopped: () => stopped })
    expect(first.items.map(item => item.status)).toEqual(['SENT', 'PENDING'])
    expect(first.channel.state).toHaveBeenCalledTimes(1)

    stopped = false
    const second = setup(['a'])

    await dispatchDue({ ...second.deps, stopped: () => stopped, isRefunded: async () => { stopped = true

 return false } })
    expect(second.repository.claim).not.toHaveBeenCalled()
  })

  it('la espera tras pasadas fallidas crece y tiene tope', () => {
    expect([1, 2, 3, 20].map(passRetryMs)).toEqual([5_000, 10_000, 20_000, 300_000])
  })
})
