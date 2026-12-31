import { PubSub } from 'graphql-subscriptions'

import { JwtTokenService } from '../../../../modules/auth/infrastructure/services/jwt-token.service'
import { accessChanged } from '../access-changed.subscription'
import { pubsubAccessEvents } from '../access-events'

describe('accessChanged: dispositivo revocado', () => {
  it('llega solo al navegador de ese dispositivo, en cualquier comercio en que esté trabajando', async () => {
    const pubsub = new PubSub()
    const token = new JwtTokenService().generate({ sub: 'emp-1', email: 'e@test.local', name: 'e' })
    const subscribe = async (deviceSecretHash: string | null) =>
      await (accessChanged.subscribe({}, { storeId: 'store-own' }, { pubsub, connectionParams: { authorization: `Bearer ${token}` }, deviceSecretHash }) as unknown as Promise<AsyncIterator<{ accessChanged: { reason: string, idStore: string } }>>)
    const otherBrowser = await subscribe('hash-other')
    const pairedBrowser = await subscribe('hash-phone')
    const otherNext = otherBrowser.next()
    const pairedNext = pairedBrowser.next()

    // Revoked in the employer's store while the phone is working in the employee's own store.
    await pubsubAccessEvents(pubsub).publish({ userId: 'emp-1', idStore: 'store-employer', kind: 'REVOKED', reason: 'DEVICE_REVOKED', deviceSecretHash: 'hash-phone' })

    expect((await pairedNext).value.accessChanged).toMatchObject({ reason: 'DEVICE_REVOKED', idStore: 'store-employer' })
    const timeout = new Promise(resolve => { setTimeout(() => { resolve('nothing') }, 50) })

    expect(await Promise.race([otherNext, timeout])).toBe('nothing')
    await otherBrowser.return?.()
    await pairedBrowser.return?.()
  })
})
