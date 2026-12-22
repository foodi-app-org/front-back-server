/** @jest-environment node */
import { GraphQLError } from 'graphql'

import { DevicePairingError } from '../../../../modules/device_pairing/domain/device-pairing'
import { loadAccess } from '../authorize'

const assertAllowed = jest.fn()
const notePresence = jest.fn()
const rememberStore = jest.fn()
const announceEmployeeEntry = jest.fn()

jest.mock('../../../../modules/device_pairing/main/device-pairing.factory', () => ({
  devicePairing: () => ({ assertAllowed, notePresence, rememberStore }),
  announceEmployeeEntry: (input: unknown) => announceEmployeeEntry(input)
}))

jest.mock('../access-resolver', () => ({
  ...jest.requireActual('../access-resolver'),
  getMembership: jest.fn(async (_ctx: unknown, userId: string, idStore: string) => ({
    idStore, userId, eId: null, role: { idRole: null, name: 'owner' }
  }))
}))

const STORE = 'store-device-admission'
const contextOf = (req?: unknown) => ({
  User: { id: 'user-1' },
  restaurant: STORE,
  req
}) as never

describe('loadAccess: device admission', () => {
  beforeEach(() => assertAllowed.mockReset())

  it('rejects an operation on a store from an unpaired network device', async () => {
    assertAllowed.mockRejectedValue(new DevicePairingError('DEVICE_NOT_PAIRED', 'Dispositivo no vinculado.'))
    const req = { ip: '192.168.1.20', get: () => undefined, cookies: {}, headers: {} }
    const error = await loadAccess(contextOf(req)).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(GraphQLError)
    expect((error as GraphQLError).extensions.code).toBe('DEVICE_NOT_PAIRED')
    expect(assertAllowed).toHaveBeenCalledWith(STORE, expect.anything())
  })

  it('lets a paired device through', async () => {
    assertAllowed.mockResolvedValue(undefined)
    const req = { ip: '192.168.1.20', get: () => undefined, cookies: {}, headers: {} }

    await expect(loadAccess(contextOf(req))).resolves.toMatchObject({ idStore: STORE })
    // Records which store this account is working in from this browser (device list "in use").
    expect(notePresence).toHaveBeenCalledWith(expect.anything(), expect.any(String), STORE)
  })

  it('does not check the device without an HTTP request (subscriptions, internal calls)', async () => {
    await expect(loadAccess(contextOf())).resolves.toMatchObject({ idStore: STORE })
    expect(assertAllowed).not.toHaveBeenCalled()
  })

  it('announces an employee switching into the store, not a first sight nor the same store', async () => {
    assertAllowed.mockResolvedValue(undefined)
    const req = { ip: '192.168.1.20', get: () => undefined, cookies: {}, headers: {} }

    rememberStore.mockReturnValueOnce(undefined)
    await loadAccess(contextOf(req))
    rememberStore.mockReturnValueOnce(STORE)
    await loadAccess(contextOf(req))
    expect(announceEmployeeEntry).not.toHaveBeenCalled()

    rememberStore.mockReturnValueOnce('own-store')
    await loadAccess(contextOf(req))
    expect(announceEmployeeEntry).toHaveBeenCalledWith(expect.objectContaining({ idStore: STORE, via: 'SWITCH', user: { id: 'user-1' } }))
  })
})
