import { GraphQLError } from 'graphql'
import { PubSub } from 'graphql-subscriptions'

import { devicePaired, devicePairedTopic } from '../infrastructure/realtime/device-paired'
import {
 employeeSignedIn, employeeSignInTopic, newEmployeeSignIn
} from '../infrastructure/realtime/employee-sign-in'

const STORE = 'store-1'
const recheck = jest.fn(async (): Promise<unknown> => undefined)
const authorizeSubscription = jest.fn(async (..._args: unknown[]) => ({ userId: 'viewer', recheck }))

jest.mock('@modules/cash_management/infrastructure/validators/cash-access', () => ({ authorizeSubscription: async (...args: unknown[]) => await authorizeSubscription(...args) }))
jest.mock('@shared/utils/logger.utils', () => ({ LogWarning: jest.fn(), LogInfo: jest.fn(), LogDanger: jest.fn() }))

const signIn = (name: string) => newEmployeeSignIn({ via: 'SIGN_IN', storeId: STORE, userId: 'u', name, email: null, deviceName: null, paired: false, ip: null })
const paired = (codeId: string) => ({ eventId: codeId, kind: 'PAIRED', storeId: STORE, codeId, deviceId: 'd', deviceName: 'Caja', at: '' })
const cases = [
  ['employeeSignedIn', async (pubsub: PubSub) => await employeeSignedIn.subscribe(null, { storeId: STORE }, { pubsub }), employeeSignInTopic(STORE), signIn, 'name'],
  ['devicePaired', async (pubsub: PubSub) => await devicePaired.subscribe(null, { storeId: STORE }, { pubsub }), devicePairedTopic(STORE), paired, 'codeId']
] as const

describe.each(cases)('%s: acceso comprobado en cada evento', (field, subscribe, topic, event, key) => {
  beforeEach(() => { recheck.mockReset().mockResolvedValue(undefined); authorizeSubscription.mockClear() })
  const open = async () => {
    const pubsub = new PubSub()
    const events = await subscribe(pubsub) as AsyncIterableIterator<Record<string, Record<string, unknown>>>

    expect((await events.next()).value[field].kind).toBe('READY')

    return { pubsub, events }
  }

  it('entrega los eventos de quien sigue con acceso', async () => {
    const { pubsub, events } = await open()

    await pubsub.publish(topic, event('uno'))
    expect((await events.next()).value[field][key]).toBe('uno')
    expect(recheck).toHaveBeenCalledTimes(2)
  })

  it('a un empleado despedido no le llega el evento y la suscripción termina', async () => {
    const { pubsub, events } = await open()
    const unsubscribe = jest.spyOn(pubsub, 'unsubscribe')

    recheck.mockRejectedValue(new GraphQLError('sin acceso'))
    await pubsub.publish(topic, event('secreto'))
    expect(await events.next()).toEqual({ done: true, value: undefined })
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    recheck.mockResolvedValue(undefined)
    await pubsub.publish(topic, event('después'))
    expect(await events.next()).toEqual({ done: true, value: undefined })
  })

  it('si la comprobación falla por la base, pierde ese evento pero no la suscripción', async () => {
    const { pubsub, events } = await open()

    recheck.mockRejectedValueOnce(new Error('SQLITE_BUSY'))
    await pubsub.publish(topic, event('perdido'))
    await pubsub.publish(topic, event('siguiente'))
    expect((await events.next()).value[field][key]).toBe('siguiente')
  })
})
