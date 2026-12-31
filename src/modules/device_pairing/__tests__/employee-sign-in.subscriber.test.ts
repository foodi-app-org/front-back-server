import { PubSub } from 'graphql-subscriptions'

import {
 EMPLOYEE_SIGNED_IN_EVENT, employeeSignInSubscriber, employeeSignInTopic, newEmployeeSignIn
} from '../infrastructure/realtime/employee-sign-in'

describe('employeeSignInSubscriber', () => {
  it('publica el inicio de sesión en el tópico del comercio', async () => {
    const pubsub = new PubSub()
    const received: unknown[] = []

    await pubsub.subscribe(employeeSignInTopic('store-a'), (payload: unknown) => { received.push(payload) })
    await pubsub.subscribe(employeeSignInTopic('store-b'), () => { throw new Error('otro comercio') })
    const payload = newEmployeeSignIn({ storeId: 'store-a', via: 'SIGN_IN', userId: 'u', name: 'Valeria', email: 'v@x.co', deviceName: 'Caja', paired: true, ip: null })
    const subscriber = employeeSignInSubscriber(pubsub)

    expect(subscriber.eventName).toBe(EMPLOYEE_SIGNED_IN_EVENT)
    await subscriber.handler({ name: EMPLOYEE_SIGNED_IN_EVENT, occurredOn: new Date(), payload })
    expect(received).toEqual([expect.objectContaining({ kind: 'SIGNED_IN', name: 'Valeria', storeId: 'store-a' })])
  })
})
