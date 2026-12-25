import { GraphQLError } from 'graphql'

const findOne = jest.fn()
const status = jest.fn()
const send = jest.fn()
const assertFeatureAvailable = jest.fn()

jest.mock('@modules/whatsapp_sessions/infrastructure/db/sequelize/models/sequelize-whatsapp-session.model', () => ({
  SequelizeWhatsappSessionModel: { schema: () => ({ findOne }) }, WhatsappSessionScope: { STORE: 'STORE' }
}))
jest.mock('@modules/whatsapp_sessions/infrastructure/gateway', () => ({ getWhatsappGateway: () => ({ status, send }) }))
jest.mock('@shared/infrastructure/authorization/feature-gates', () => ({ assertFeatureAvailable }))

import { whatsappChannel } from '../infrastructure/whatsapp-channel'

describe('canal de WhatsApp del comercio', () => {
  const channel = whatsappChannel('5b0a4c1e-7d32-4f86-9a11-2c3d4e5f6a7b')

  beforeEach(() => { jest.resetAllMocks(); findOne.mockResolvedValue({ remoteSessionId: 'r1' }) })

  it('plan sin WhatsApp: bloqueado, sin consultar el servicio; otro fallo del control no se confunde con eso', async () => {
    assertFeatureAvailable.mockRejectedValueOnce(new GraphQLError('no', { extensions: { code: 'FEATURE_LOCKED' } }))
    expect(await channel.state()).toEqual({ state: 'LOCKED', sessionId: null })
    expect(status).not.toHaveBeenCalled()
    assertFeatureAvailable.mockRejectedValueOnce(new Error('base bloqueada'))
    await expect(channel.state()).rejects.toThrow('base bloqueada')
  })

  it('sin sesión guardada: no vinculado', async () => {
    findOne.mockResolvedValue(null)
    expect(await channel.state()).toEqual({ state: 'NOT_LINKED', sessionId: null })
  })

  it.each([
    [{ status: 'ready' }, 'CONNECTED'], [{ status: 'ready', health: 'degraded' }, 'NO_INTERNET'], [{ status: 'unavailable' }, 'UNAVAILABLE'],
    [{ status: 'qr_pending' }, 'NOT_LINKED'], [{ status: 'disconnected', phase: 'reauth_required' }, 'NOT_LINKED'], [{ status: 'disconnected', linked: false }, 'NOT_LINKED'],
    [{ status: 'connecting' }, 'CONNECTING'], [{ status: 'authenticated' }, 'CONNECTING'], [{ status: 'disconnected', phase: 'reconnecting' }, 'CONNECTING'],
    [{ status: 'disconnected', linked: true }, 'DISCONNECTED']
  ])('%j → %s', async (live, state) => {
    status.mockResolvedValue(live)
    expect(await channel.state()).toEqual({ state, sessionId: 'r1' })
  })

  it('traduce el resultado del envío', async () => {
    send.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, reason: 'NUMBER_NOT_ON_WHATSAPP', message: '' })
    expect(await channel.send('r1', '573001234567', 'Hola')).toBe('OK')
    expect(send).toHaveBeenCalledWith('r1', '573001234567', 'Hola')
    expect(await channel.send('r1', '573001234567', 'Hola')).toBe('NUMBER_NOT_ON_WHATSAPP')
  })
})
