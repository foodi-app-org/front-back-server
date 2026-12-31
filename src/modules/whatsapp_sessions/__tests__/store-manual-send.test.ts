/**
 * @jest-environment node
 */
import {
 createWhatsappSendLimits, type WhatsappSendLimits,WhatsappSessionsService
} from '../application/whatsapp-sessions.service'
import type {
 CampaignResult, RemoteSessionState, SendResult, WhatsappGatewayPort
} from '../domain/whatsapp-gateway.port'
import { SequelizeWhatsappSessionModel, WhatsappSessionScope } from '../infrastructure/db/sequelize/models/sequelize-whatsapp-session.model'

jest.mock('../infrastructure/realtime/whatsapp-session-events', () => ({ rememberWhatsappSession: jest.fn() }))
jest.mock('../../../shared/utils/logger.utils', () => ({ LogInfo: jest.fn() }))

const row = {
  id: 'row-1', idStore: 'store-a', scope: WhatsappSessionScope.STORE, ownerUserId: null,
  remoteSessionId: 'vt_store', status: 'ready', phone: '573', lastStatusAt: null,
  update: jest.fn(async () => undefined)
}
const gateway = (state: Partial<RemoteSessionState>, send: SendResult = { ok: true }, campaign: CampaignResult = { ok: true, campaignId: 9, totalContacts: 2, queued: 2 }) => {
  const calls = { send: [] as unknown[], campaign: [] as unknown[] }
  const port: WhatsappGatewayPort = {
    start: jest.fn(),
    status: jest.fn(async () => ({ status: 'ready', qr: null, phone: '573', ...state }) as RemoteSessionState),
    send: jest.fn(async (...args: unknown[]) => { calls.send.push(args)

 return send }),
    sendCampaign: jest.fn(async (...args: unknown[]) => { calls.campaign.push(args)

 return campaign }),
    listContacts: jest.fn(),
    cancelLink: jest.fn(),
    logout: jest.fn()
  }

  return { port, calls }
}
const service = (permissions: Record<string, string[]>, port: WhatsappGatewayPort, found: unknown = row, limits: WhatsappSendLimits = createWhatsappSendLimits({})) => {
  jest.spyOn(SequelizeWhatsappSessionModel, 'schema').mockReturnValue({ findOne: jest.fn(async () => found) } as never)

  return new WhatsappSessionsService({ idStore: 'store-a', userId: 'u1', isOwner: false, eId: null, role: null, permissions } as never, port, limits)
}
const MANAGE = { whatsapp: ['read', 'update'] }

afterEach(() => { jest.restoreAllMocks() })

describe('Envío manual desde el WhatsApp del comercio', () => {
  it('sin whatsapp:update no envía', async () => {
    const { port, calls } = gateway({})

    await expect(service({ whatsapp: ['read'] }, port).sendStoreMessage('3001', 'hola')).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
    expect(calls.send).toHaveLength(0)
  })

  it('sesión del comercio sin vincular o no lista: no llama al servicio', async () => {
    const missing = gateway({})

    await expect(service(MANAGE, missing.port, null).sendStoreMessage('3001', 'hola')).resolves.toMatchObject({ success: false, code: 'SENDER_NOT_AVAILABLE' })
    const notReady = gateway({ status: 'connecting', phase: 'reconnecting' })

    await expect(service(MANAGE, notReady.port).sendStoreMessage('3001', 'hola')).resolves.toMatchObject({ success: false, code: 'SENDER_NOT_AVAILABLE' })
    expect(missing.calls.send).toHaveLength(0)
    expect(notReady.calls.send).toHaveLength(0)
  })

  it('envía por la sesión del comercio y conserva UNCONFIRMED (no reenviar)', async () => {
    const ok = gateway({})

    await expect(service(MANAGE, ok.port).sendStoreMessage(' 3001 ', ' hola ')).resolves.toEqual({ success: true, code: null, message: 'Mensaje enviado.' })
    expect(ok.calls.send[0]).toEqual(['vt_store', '3001', 'hola'])
    const unsure = gateway({}, { ok: false, reason: 'UNCONFIRMED', message: 'No se pudo confirmar.' })

    await expect(service(MANAGE, unsure.port).sendStoreMessage('3001', 'hola')).resolves.toEqual({ success: false, code: 'UNCONFIRMED', message: 'No se pudo confirmar.' })
  })

  it('valida mensaje vacío o demasiado largo antes de consultar la sesión', async () => {
    const { port } = gateway({})

    await expect(service(MANAGE, port).sendStoreMessage('3001', '   ')).resolves.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(service(MANAGE, port).sendStoreMessage('3001', 'x'.repeat(4097))).resolves.toMatchObject({ code: 'INVALID_INPUT' })
    expect(port.status).not.toHaveBeenCalled()
  })
})

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16, 1)])
const pngFile = (filename = 'promo.png') => ({ ok: true as const, bytes: PNG, filename })

describe('Imagen en el envío manual y en campañas', () => {
  it('con imagen el texto es pie de foto opcional; la imagen llega al servicio en base64 con su tipo real', async () => {
    const { port, calls } = gateway({})

    await expect(service(MANAGE, port).sendStoreMessage('3001', '  ', pngFile('foto.jpg'))).resolves.toMatchObject({ success: true })
    expect(calls.send[0]).toEqual(['vt_store', '3001', '', { data: PNG.toString('base64'), filename: 'foto.png' }])
    await service(MANAGE, port).sendStoreCampaign(['3001'], '*Promo*', 'Promo', pngFile())
    expect(calls.campaign[0]).toEqual(['vt_store', ['3001'], '*Promo*', 'Promo', { data: PNG.toString('base64'), filename: 'promo.png' }])
  })

  it('imagen falsa, ilegible o pie de más de 1024: INVALID_INPUT sin consultar la sesión ni gastar cupo', async () => {
    const { port, calls } = gateway({})
    const limits = createWhatsappSendLimits({ WHATSAPP_MANUAL_SEND_PER_HOUR: '1', WHATSAPP_CAMPAIGNS_PER_HOUR: '1' })
    const svc = service(MANAGE, port, row, limits)
    const fake = { ok: true as const, bytes: Buffer.from('<svg onload=alert(1)>'), filename: 'x.png' }

    await expect(svc.sendStoreMessage('3001', 'hola', fake)).resolves.toEqual({ success: false, code: 'INVALID_INPUT', message: 'Solo se admiten imágenes JPG, PNG o WebP.' })
    await expect(svc.sendStoreMessage('3001', 'hola', { ok: false, message: 'La imagen supera 5 MB.' })).resolves.toMatchObject({ code: 'INVALID_INPUT', message: 'La imagen supera 5 MB.' })
    await expect(svc.sendStoreMessage('3001', 'x'.repeat(1025), pngFile())).resolves.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(svc.sendStoreCampaign(['3001'], 'hola', null, fake)).resolves.toMatchObject({ success: false, code: 'INVALID_INPUT' })
    expect(port.status).not.toHaveBeenCalled()
    expect(calls.send).toHaveLength(0)
    expect(calls.campaign).toHaveLength(0)
    // The quota (1/h) is still available.
    await expect(svc.sendStoreMessage('3001', 'hola', pngFile())).resolves.toMatchObject({ success: true })
    await expect(svc.sendStoreCampaign(['3001'], 'hola', null, pngFile())).resolves.toMatchObject({ success: true })
  })

  it('sin imagen el texto sigue siendo obligatorio y hasta 4096', async () => {
    const { port } = gateway({})

    await expect(service(MANAGE, port).sendStoreMessage('3001', 'x'.repeat(1025))).resolves.toMatchObject({ success: true })
    await expect(service(MANAGE, port).sendStoreMessage('3001', '', null)).resolves.toMatchObject({ code: 'INVALID_INPUT' })
  })
})

describe('Campaña desde el WhatsApp del comercio', () => {
  it('quita duplicados y vacíos y crea la campaña por la sesión del comercio', async () => {
    const { port, calls } = gateway({})

    await expect(service(MANAGE, port).sendStoreCampaign(['3001', ' 3001', '', '3002'], 'hola', ' Promo '))
      .resolves.toMatchObject({ success: true, campaignId: 9, queued: 2, totalContacts: 2 })
    expect(calls.campaign[0]).toEqual(['vt_store', ['3001', '3002'], 'hola', 'Promo'])
  })

  it('más de 1000 números o sin mensaje: rechazada sin llamar al servicio', async () => {
    const { port, calls } = gateway({})
    const many = Array.from({ length: 1001 }, (_, i) => `300${i}`)

    await expect(service(MANAGE, port).sendStoreCampaign(many, 'hola')).resolves.toMatchObject({ success: false, code: 'INVALID_INPUT' })
    await expect(service(MANAGE, port).sendStoreCampaign(['3001'], ' ')).resolves.toMatchObject({ success: false, code: 'INVALID_INPUT' })
    expect(calls.campaign).toHaveLength(0)
  })

  it('sin whatsapp:update no crea campañas', async () => {
    const { port, calls } = gateway({})

    await expect(service({ whatsapp: ['read'] }, port).sendStoreCampaign(['3001'], 'hola')).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
    expect(calls.campaign).toHaveLength(0)
  })

  it('campaña en curso se informa tal cual', async () => {
    const { port } = gateway({}, { ok: true }, { ok: false, reason: 'CAMPAIGN_RUNNING', message: 'Ya hay una campaña en ejecución.' })

    await expect(service(MANAGE, port).sendStoreCampaign(['3001'], 'hola')).resolves.toMatchObject({ success: false, code: 'CAMPAIGN_RUNNING', campaignId: null })
  })
})

describe('Límite por hora del WhatsApp del comercio', () => {
  it('envíos manuales: al superar el límite responde RATE_LIMITED sin llamar al servicio; la ventana se libera', async () => {
    let now = 0
    const limits = createWhatsappSendLimits({ WHATSAPP_MANUAL_SEND_PER_HOUR: '2' }, () => now)
    const { port, calls } = gateway({})
    const svc = service(MANAGE, port, row, limits)

    await expect(svc.sendStoreMessage('3001', 'a')).resolves.toMatchObject({ success: true })
    await expect(svc.sendStoreMessage('3001', 'b')).resolves.toMatchObject({ success: true })
    await expect(svc.sendStoreMessage('3001', 'c')).resolves.toMatchObject({ success: false, code: 'RATE_LIMITED', message: expect.stringContaining('límite') })
    expect(calls.send).toHaveLength(2)
    now = 3600_001
    await expect(svc.sendStoreMessage('3001', 'd')).resolves.toMatchObject({ success: true })
    expect(calls.send).toHaveLength(3)
  })

  it('validaciones fallidas y sesión no lista no consumen cupo', async () => {
    const limits = createWhatsappSendLimits({ WHATSAPP_MANUAL_SEND_PER_HOUR: '1', WHATSAPP_CAMPAIGNS_PER_HOUR: '1' })
    const notReady = gateway({ status: 'connecting' })
    const down = service(MANAGE, notReady.port, row, limits)

    await expect(down.sendStoreMessage('3001', ' ')).resolves.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(down.sendStoreMessage('3001', 'hola')).resolves.toMatchObject({ code: 'SENDER_NOT_AVAILABLE' })
    await expect(down.sendStoreCampaign(['3001'], ' ')).resolves.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(down.sendStoreCampaign(['3001'], 'hola')).resolves.toMatchObject({ code: 'SENDER_NOT_AVAILABLE' })
    const ok = gateway({})
    const up = service(MANAGE, ok.port, row, limits)

    await expect(up.sendStoreMessage('3001', 'hola')).resolves.toMatchObject({ success: true })
    await expect(up.sendStoreCampaign(['3001'], 'hola')).resolves.toMatchObject({ success: true })
  })

  it('campañas: por defecto 3 por hora; la cuarta responde RATE_LIMITED sin llamar al servicio', async () => {
    const limits = createWhatsappSendLimits({})
    const { port, calls } = gateway({})
    const svc = service(MANAGE, port, row, limits)

    for (let i = 0; i < 3; i++) await expect(svc.sendStoreCampaign(['3001'], 'hola')).resolves.toMatchObject({ success: true })
    await expect(svc.sendStoreCampaign(['3001'], 'hola')).resolves.toEqual({
      success: false, code: 'RATE_LIMITED', message: expect.stringContaining('límite de campañas'), campaignId: null, totalContacts: 1, queued: 0
    })
    expect(calls.campaign).toHaveLength(3)
  })

  it('el límite es por comercio y un valor de entorno inválido usa el por defecto', async () => {
    const limits = createWhatsappSendLimits({ WHATSAPP_MANUAL_SEND_PER_HOUR: 'abc' })

    for (let i = 0; i < 60; i++) expect(limits.manual('store-a')).not.toBeNull()
    expect(limits.manual('store-a')).toBeNull()
    expect(limits.manual('store-b')).not.toBeNull()
  })

  it('rechazos que garantizan "no enviado" devuelven el cupo; UNCONFIRMED y UNKNOWN lo consumen', async () => {
    const limits = createWhatsappSendLimits({ WHATSAPP_MANUAL_SEND_PER_HOUR: '1', WHATSAPP_CAMPAIGNS_PER_HOUR: '1' })

    for (const reason of ['SERVICE_UNAVAILABLE', 'SESSION_NOT_READY', 'INVALID_PHONE'] as const) {
      const { port } = gateway({}, { ok: false, reason, message: 'no' })

      await expect(service(MANAGE, port, row, limits).sendStoreMessage('3001', 'hola')).resolves.toMatchObject({ code: reason })
    }
    for (const reason of ['CAMPAIGN_RUNNING', 'SERVICE_UNAVAILABLE', 'SESSION_NOT_READY', 'INVALID_INPUT'] as const) {
      const { port } = gateway({}, { ok: true }, { ok: false, reason, message: 'no' })

      await expect(service(MANAGE, port, row, limits).sendStoreCampaign(['3001'], 'hola')).resolves.toMatchObject({ code: reason })
    }
    const unsure = gateway({}, { ok: false, reason: 'UNCONFIRMED', message: '?' }, { ok: false, reason: 'UNCONFIRMED', message: '?' })
    const svc = service(MANAGE, unsure.port, row, limits)

    await expect(svc.sendStoreMessage('3001', 'hola')).resolves.toMatchObject({ code: 'UNCONFIRMED' })
    await expect(svc.sendStoreCampaign(['3001'], 'hola')).resolves.toMatchObject({ code: 'UNCONFIRMED' })
    await expect(svc.sendStoreMessage('3001', 'hola')).resolves.toMatchObject({ code: 'RATE_LIMITED' })
    await expect(svc.sendStoreCampaign(['3001'], 'hola')).resolves.toMatchObject({ code: 'RATE_LIMITED' })
    expect(unsure.calls.send).toHaveLength(1)
    expect(unsure.calls.campaign).toHaveLength(1)

    const other = createWhatsappSendLimits({ WHATSAPP_MANUAL_SEND_PER_HOUR: '1' })
    const unknown = gateway({}, { ok: false, reason: 'UNKNOWN', message: '?' })

    await service(MANAGE, unknown.port, row, other).sendStoreMessage('3001', 'hola')
    await expect(service(MANAGE, unknown.port, row, other).sendStoreMessage('3001', 'hola')).resolves.toMatchObject({ code: 'RATE_LIMITED' })
  })

  it('reserva antes del servicio: dos envíos simultáneos no superan el tope; liberar es idempotente', async () => {
    const limits = createWhatsappSendLimits({ WHATSAPP_MANUAL_SEND_PER_HOUR: '1' })
    const { port, calls } = gateway({})
    const svc = service(MANAGE, port, row, limits)
    const results = await Promise.all([svc.sendStoreMessage('3001', 'a'), svc.sendStoreMessage('3002', 'b')])

    expect(results.map(result => result.code).sort()).toEqual(['RATE_LIMITED', null].sort())
    expect(calls.send).toHaveLength(1)

    const quota = createWhatsappSendLimits({ WHATSAPP_CAMPAIGNS_PER_HOUR: '2' }).campaign
    const first = quota('s')

    expect(quota('s')).not.toBeNull()
    first?.(); first?.()
    expect(quota('s')).not.toBeNull()
    expect(quota('s')).toBeNull()
  })
})

describe('Vista de la sesión · causa del fallo', () => {
  it('reenvía la causa y la salud solo desde la lista conocida', async () => {
    const known = gateway({ status: 'connecting', phase: 'reconnecting', lastErrorKind: 'PROFILE_LOCKED', health: 'degraded' })

    await expect(service(MANAGE, known.port).get('row-1')).resolves.toMatchObject({ failureKind: 'PROFILE_LOCKED', health: 'degraded' })
    const downloading = gateway({ status: 'connecting', phase: 'starting', lastErrorKind: 'BROWSER_DOWNLOADING' })

    await expect(service(MANAGE, downloading.port).get('row-1')).resolves.toMatchObject({ failureKind: 'BROWSER_DOWNLOADING' })
    const unknown = gateway({ status: 'connecting', phase: 'reconnecting', lastErrorKind: 'tel 573001234567', health: 'weird' as never })

    await expect(service(MANAGE, unknown.port).get('row-1')).resolves.toMatchObject({ failureKind: null, health: null })
  })
})
