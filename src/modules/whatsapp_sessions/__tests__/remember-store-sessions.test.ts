/**
 * @jest-environment node
 */
const findAll = jest.fn()
const schema = jest.fn(() => ({ findAll }))

jest.mock('../infrastructure/db/sequelize/models/sequelize-whatsapp-session.model', () => ({
  SequelizeWhatsappSessionModel: { schema },
  WhatsappSessionScope: { STORE: 'STORE', USER: 'USER' }
}))
jest.mock('../../../shared/utils/logger.utils', () => ({ LogInfo: jest.fn(), LogWarning: jest.fn() }))

import { rememberStoreWhatsappSessions } from '../application/whatsapp-sessions.service'
import { forgetWhatsappSessionsForTests, toSessionChange } from '../infrastructure/realtime/whatsapp-session-events'

const received = {
  v: 1, type: 'session.message.received', seq: 1, sessionId: 'vt_store_a', generation: 1, at: '2026-12-17T00:00:00.000Z',
  message: { id: 'false_1@c.us_X', phone: '573001112233', text: 'Hola T-12345678', receivedAt: '2026-12-17T00:00:00.000Z' }
}

describe('rememberStoreWhatsappSessions', () => {
  beforeEach(() => {
    forgetWhatsappSessionsForTests()
    findAll.mockReset()
    schema.mockClear()
  })

  it('tras un reinicio el relay descarta los avisos hasta cargar las sesiones del comercio', async () => {
    expect(toSessionChange(received as never)).toBeNull()
    findAll.mockResolvedValue([{ id: 'row-1', idStore: 'store-a', scope: 'STORE', ownerUserId: null, remoteSessionId: 'vt_store_a' }])

    await rememberStoreWhatsappSessions('store-a')

    expect(findAll).toHaveBeenCalledWith({ attributes: ['id', 'idStore', 'scope', 'ownerUserId', 'remoteSessionId'], where: { idStore: 'store-a' } })
    const change = toSessionChange(received as never)

    expect(change).toMatchObject({ eventType: 'MESSAGE_RECEIVED', storeId: 'store-a', sessionId: 'row-1', scope: 'STORE' })
    expect(change?.message?.saleCode).toBe('T-12345678')
  })

  it('si la consulta falla no lanza: la suscripción sigue y el enrutamiento queda como estaba', async () => {
    findAll.mockRejectedValue(new Error('no such table'))
    await expect(rememberStoreWhatsappSessions('store-a')).resolves.toBeUndefined()
    expect(toSessionChange(received as never)).toBeNull()
  })
})
