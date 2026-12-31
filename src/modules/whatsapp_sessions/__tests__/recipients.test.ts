/**
 * @jest-environment node
 */
import type { StoreSessionResolver } from '../application/whatsapp-contact-import.service'
import { MAX_RECIPIENT_LIMIT, WhatsappRecipientsService } from '../application/whatsapp-recipients.service'
import {
 type ClientDirectoryPort, type ClientRecipientRow, isSendableKey, type WhatsappAddressBookEntry
} from '../domain/client-directory.port'
import type { ContactsResult, WhatsappGatewayPort } from '../domain/whatsapp-gateway.port'

const CLIENTS: ClientRecipientRow[] = [
  { id: 'c1', name: 'Ana Pérez', clientNumber: '3001112233' },
  { id: 'c2', name: 'Bruno', clientNumber: '+1 555 123 4567' },
  { id: 'c3', name: '', clientNumber: '604 1234567' }
]
const CONTACTS: WhatsappAddressBookEntry[] = [
  { phone: '573004445566', name: null, pushname: 'Carlos', saved: false },
  { phone: '573001112233', name: 'Ána', pushname: null, saved: true },
  { phone: '15551234567', name: 'Extranjero', pushname: null, saved: true }
]
const setup = ({
  permissions = { whatsapp: ['read', 'update'], clients: ['read'] } as Record<string, string[]>,
  contacts = { ok: true, contacts: CONTACTS } as ContactsResult,
  rows = CLIENTS,
  session = { remoteSessionId: 'vt_store', ready: true } as Awaited<ReturnType<StoreSessionResolver['managedStoreSession']>>
} = {}) => {
  const searchClients = jest.fn(async (_idStore: string) => rows)
  const directory = { existingPhoneKeys: jest.fn(), createMany: jest.fn(), clientsWithPhone: searchClients } as unknown as ClientDirectoryPort
  const gateway = { listContacts: jest.fn(async () => contacts) } as unknown as WhatsappGatewayPort
  const sessions: StoreSessionResolver = { managedStoreSession: jest.fn(async () => session) }
  const svc = new WhatsappRecipientsService({ idStore: 'store-a', userId: 'u1', permissions } as never, gateway, directory, sessions)

  return { svc, searchClients, gateway }
}

describe('isSendableKey', () => {
  it('solo celulares de Colombia', () => {
    expect(isSendableKey('573001234567')).toBe(true)
    expect(isSendableKey('15551234567')).toBe(false)
    expect(isSendableKey('576041234567')).toBe(false)
    expect(isSendableKey(null)).toBe(false)
  })
})

describe('Destinatarios · clientes', () => {
  it('busca en el comercio y marca qué números se pueden enviar (+57…)', async () => {
    const { svc, searchClients } = setup()
    const result = await svc.search('CLIENTS')

    expect(searchClients).toHaveBeenCalledWith('store-a')
    expect(result.recipients).toEqual([
      { id: 'c1', name: 'Ana Pérez', displayPhone: '3001112233', phone: '+573001112233', sendable: true, saved: null },
      { id: 'c2', name: 'Bruno', displayPhone: '+15551234567', phone: null, sendable: false, saved: null },
      { id: 'c3', name: null, displayPhone: '+6041234567', phone: null, sendable: false, saved: null }
    ])
    expect(result.truncated).toBe(false)
  })

  it('busca sin distinguir tildes ni mayúsculas, y por dígitos del número', async () => {
    const { svc } = setup()

    expect((await svc.search('CLIENTS', '  PEREZ ')).recipients.map(r => r.id)).toEqual(['c1'])
    expect((await svc.search('CLIENTS', '111 22')).recipients.map(r => r.id)).toEqual(['c1'])
    expect((await svc.search('CLIENTS', 'zzz')).recipients).toEqual([])
  })

  it('avisa cuando hay más coincidencias que el límite y acota el límite', async () => {
    const many = Array.from({ length: MAX_RECIPIENT_LIMIT + 5 }, (_, i) => ({ id: `c${i}`, name: `Cliente ${i}`, clientNumber: `300${String(i).padStart(7, '0')}` }))
    const { svc } = setup({ rows: many })

    expect((await svc.search('CLIENTS', '', 2))).toMatchObject({ truncated: true, recipients: [{}, {}] })
    const capped = await svc.search('CLIENTS', '', 50_000)

    expect(capped.recipients).toHaveLength(MAX_RECIPIENT_LIMIT)
    expect(capped.truncated).toBe(true)
  })

  it('sin clients:read o sin gestionar el WhatsApp del comercio: FORBIDDEN sin consultar', async () => {
    const noClients = setup({ permissions: { whatsapp: ['update'] } })

    await expect(noClients.svc.search('CLIENTS')).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
    expect(noClients.searchClients).not.toHaveBeenCalled()
    const noManage = setup({ permissions: { whatsapp: ['read'], clients: ['read'] } })

    await expect(noManage.svc.search('CLIENTS')).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
  })
})

describe('Destinatarios · contactos de WhatsApp', () => {
  it('basta con gestionar el WhatsApp (sin clients:read); guardados primero y búsqueda sin tildes', async () => {
    const { svc } = setup({ permissions: { whatsapp: ['read', 'update'] } })
    const all = await svc.search('WHATSAPP')

    expect(all.recipients.map(r => [r.name, r.phone, r.saved])).toEqual([
      ['Ána', '+573001112233', true], ['Extranjero', null, true], ['Carlos', '+573004445566', false]
    ])
    expect((await svc.search('WHATSAPP', 'ana')).recipients.map(r => r.id)).toEqual(['573001112233'])
    expect((await svc.search('WHATSAPP', '4445')).recipients.map(r => r.id)).toEqual(['573004445566'])
  })

  it('sesión no lista o servicio caído: se informa sin lista vacía como éxito', async () => {
    const notReady = setup({ session: { remoteSessionId: 'vt_store', ready: false } })

    await expect(notReady.svc.search('WHATSAPP')).resolves.toMatchObject({ success: false, code: 'SENDER_NOT_AVAILABLE', recipients: [] })
    const down = setup({ contacts: { ok: false, reason: 'SERVICE_UNAVAILABLE', message: 'No respondió.' } })

    await expect(down.svc.search('WHATSAPP')).resolves.toMatchObject({ success: false, code: 'SERVICE_UNAVAILABLE' })
  })
})
