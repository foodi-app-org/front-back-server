import { type DispatchDeps, dispatchDue } from '../application/dispatch-notifications'
import { type DeliveryResult, passRetryMs } from '../domain/notification-policy'
import type {
 ClaimResult, OrderNotification, OrderNotificationsRepository
} from '../domain/order-notifications.ports'

const NOW = 1_000_000

type Item = { id: string, status: string, nextAttemptAtMs: number, claim?: ClaimResult['kind'] }

/** Cola en memoria con las mismas reglas de `due`, `defer` y `close`; las del repositorio real se prueban aparte. */
const setup = (ids: string[], results: Partial<Record<string, ClaimResult['kind']>> = {}, sends: DeliveryResult[] = []) => {
  const items: Item[] = ids.map(id => ({ id, status: 'PENDING', nextAttemptAtMs: 0, claim: results[id] }))
  const find = (id: string) => items.find(item => item.id === id)!
  const notification = (item: Item) => ({ id: item.id, pCodeRef: item.id }) as OrderNotification
  let reserved = 0
  const repository = {
    sweep: async () => [],
    due: async (now: number, limit: number) => items.filter(item => item.status === 'PENDING' && item.nextAttemptAtMs <= now).slice(0, limit).map(notification),
    defer: jest.fn(async (id: string, at: number) => { if (find(id).status === 'PENDING') find(id).nextAttemptAtMs = at }),
    deferDue: jest.fn(async (_now: number, at: number) => { for (const item of items) if (item.status === 'PENDING') item.nextAttemptAtMs = at

 return [] }),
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
    repository: repository as unknown as OrderNotificationsRepository, channel, isRefunded: async () => false, onChanged: () => undefined, now: () => NOW,
    allow: () => { reserved += 1

 return () => { reserved -= 1 } }
  }

  return { items, find, repository, channel, deps, reserved: () => reserved }
}

describe('despacho de avisos', () => {
  it('función no incluida en el plan: cierra sin enviar ni gastar cupo', async () => {
    const { deps, channel, repository, reserved } = setup(['a', 'b'])

    channel.state.mockResolvedValue({ state: 'LOCKED', sessionId: null })
    await dispatchDue(deps)
    expect(repository.close.mock.calls.map(call => call.slice(0, 3))).toEqual([['a', 'SKIPPED', 'CHANNEL_LOCKED'], ['b', 'SKIPPED', 'CHANNEL_LOCKED']])
    expect(channel.send).not.toHaveBeenCalled()
    expect(reserved()).toBe(0)
  })

  it.each(['isRefunded', 'claim'])('un fallo de %s aplaza ese aviso y los demás salen', async where => {
    const { deps, channel, repository, find, reserved } = setup(['a', 'b'])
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
    expect(reserved()).toBe(1)
  })

  it('si falla guardar el resultado no se reenvía y el cupo cuenta', async () => {
    const { deps, channel, repository, find, reserved } = setup(['a'])

    repository.complete.mockRejectedValue(new Error('disco lleno'))
    await dispatchDue(deps)
    expect(channel.send).toHaveBeenCalledTimes(1)
    expect(find('a').status).toBe('SENDING')
    expect(reserved()).toBe(1)
  })

  it('el fallo del canal interrumpe la pasada', async () => {
    const { deps, channel } = setup(['a'])

    channel.state.mockRejectedValue(new Error('base bloqueada'))
    await expect(dispatchDue(deps)).rejects.toThrow('base bloqueada')
  })

  it.each([
    ['BUSY', 'OK', 0], ['CLOSED', 'OK', 0], ['SEND', 'SERVICE_UNAVAILABLE', 0], ['SEND', 'INVALID_PHONE', 0],
    ['SEND', 'OK', 1], ['SEND', 'UNKNOWN', 1], ['SEND', 'NUMBER_NOT_ON_WHATSAPP', 1]
  ] as const)('cupo: reclamo %s con resultado %s consume %i', async (kind, result, used) => {
    const { deps, reserved } = setup(['a'], { a: kind }, [result])

    await dispatchDue(deps)
    expect(reserved()).toBe(used)
  })

  it('un pedido con otro envío en curso espera sin ocupar la cola ni frenar a los demás', async () => {
    const { deps, channel, find } = setup(['a', 'b'], { a: 'BUSY' })

    await dispatchDue(deps)
    expect(find('a')).toMatchObject({ status: 'PENDING', nextAttemptAtMs: NOW + 30_000 })
    expect(channel.send).toHaveBeenCalledTimes(1)
  })

  it('cupo agotado: aplaza todo', async () => {
    const { deps, channel, repository } = setup(['a', 'b'])

    await dispatchDue({ ...deps, allow: () => null })
    expect(repository.deferDue).toHaveBeenCalledWith(NOW, NOW + 300_000, 'RATE_LIMITED')
    expect(channel.send).not.toHaveBeenCalled()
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
    expect(second.reserved()).toBe(0)
  })

  it('la espera tras pasadas fallidas crece y tiene tope', () => {
    expect([1, 2, 3, 20].map(passRetryMs)).toEqual([5_000, 10_000, 20_000, 300_000])
  })
})
