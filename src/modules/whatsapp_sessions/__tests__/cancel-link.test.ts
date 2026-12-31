/**
 * @jest-environment node
 */
import { WhatsappSessionsService } from '../application/whatsapp-sessions.service'
import type { CancelLinkResult, WhatsappGatewayPort } from '../domain/whatsapp-gateway.port'
import { SequelizeWhatsappSessionModel, WhatsappSessionScope } from '../infrastructure/db/sequelize/models/sequelize-whatsapp-session.model'

jest.mock('../infrastructure/realtime/whatsapp-session-events', () => ({ rememberWhatsappSession: jest.fn() }))

const row = (patch: Record<string, unknown> = {}) => ({
  id: 'row-1', idStore: 'store-a', scope: WhatsappSessionScope.STORE, ownerUserId: null,
  remoteSessionId: 'vt_store', status: 'qr_pending', phone: null, lastStatusAt: null,
  update: jest.fn(async () => undefined), ...patch
})
const setup = (permissions: Record<string, string[]>, found: unknown, result: CancelLinkResult) => {
  const cancelLink = jest.fn(async () => result)
  const gateway = { cancelLink, status: jest.fn(), logout: jest.fn() }

  jest.spyOn(SequelizeWhatsappSessionModel, 'schema').mockReturnValue({ findOne: jest.fn(async () => found) } as never)
  const service = new WhatsappSessionsService({ idStore: 'store-a', userId: 'u1', isOwner: false, eId: null, role: null, permissions } as never, gateway as unknown as WhatsappGatewayPort)

  return { service, cancelLink, logout: gateway.logout }
}
const MANAGE = { whatsapp: ['read', 'update'] }
const CANCELLED: CancelLinkResult = { ok: true, cancelled: true, state: { status: 'disconnected', qr: null, phone: null, phase: 'stopped', linked: false } }
const LATE: CancelLinkResult = { ok: true, cancelled: false, state: { status: 'authenticated', qr: null, phone: null, phase: 'authenticated', linked: true } }

afterEach(() => { jest.restoreAllMocks() })

describe('Cancelar la vinculación de WhatsApp', () => {
  it('cancela, guarda el estado y nunca desvincula', async () => {
    const found = row()
    const { service, cancelLink, logout } = setup(MANAGE, found, CANCELLED)

    await expect(service.cancelLink('row-1')).resolves.toMatchObject({ phase: 'stopped', status: 'disconnected', qr: null, notice: null })
    expect(cancelLink).toHaveBeenCalledWith('vt_store')
    expect(found.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'disconnected' }))
    expect(logout).not.toHaveBeenCalled()
  })

  it('el teléfono escaneó antes: devuelve el estado real y lo avisa', async () => {
    const { service } = setup(MANAGE, row(), LATE)

    await expect(service.cancelLink('row-1')).resolves.toMatchObject({ phase: 'authenticated', linked: true, notice: expect.stringMatching(/ya había quedado vinculado/) })
  })

  it('sin permiso, WhatsApp de otra persona o de otro comercio: prohibido y no llama al servicio', async () => {
    const cases: Array<[Record<string, string[]>, unknown]> = [
      [{ whatsapp: ['read'] }, row()],
      [MANAGE, row({ scope: WhatsappSessionScope.USER, ownerUserId: 'otro' })],
      [MANAGE, row({ idStore: 'store-b' })],
      [MANAGE, null]
    ]

    for (const [permissions, found] of cases) {
      const { service, cancelLink } = setup(permissions, found, CANCELLED)

      await expect(service.cancelLink('row-1')).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
      expect(cancelLink).not.toHaveBeenCalled()
    }
  })

  it('el dueño cancela su propio WhatsApp sin permisos del comercio', async () => {
    const { service } = setup({}, row({ scope: WhatsappSessionScope.USER, ownerUserId: 'u1' }), CANCELLED)

    await expect(service.cancelLink('row-1')).resolves.toMatchObject({ phase: 'stopped' })
  })

  it('servicio caído o antiguo: error claro y el estado guardado no cambia', async () => {
    const found = row()
    const { service } = setup(MANAGE, found, { ok: false, message: 'El servicio de WhatsApp no responde.' })

    await expect(service.cancelLink('row-1')).rejects.toMatchObject({ message: 'El servicio de WhatsApp no responde.', extensions: { code: 'WHATSAPP_CANCEL_FAILED' } })
    expect(found.update).not.toHaveBeenCalled()
  })
})
