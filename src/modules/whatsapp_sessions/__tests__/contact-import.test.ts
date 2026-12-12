/**
 * @jest-environment node
 */
import { MAX_WHATSAPP_CONTACT_IMPORT, WhatsappContactImportService, type StoreSessionResolver } from '../application/whatsapp-contact-import.service'
import { type ClientDirectoryPort, type NewClientFromWhatsapp, phoneKey, toClientNumber, type WhatsappAddressBookEntry } from '../domain/client-directory.port'
import type { ContactsResult, WhatsappGatewayPort } from '../domain/whatsapp-gateway.port'

jest.mock('../../../shared/utils/logger.utils', () => ({ LogInfo: jest.fn(), LogDanger: jest.fn() }))
// eslint-disable-next-line @typescript-eslint/no-require-imports
const logger = jest.requireMock('../../../shared/utils/logger.utils') as { LogInfo: jest.Mock, LogDanger: jest.Mock }

const CONTACTS: WhatsappAddressBookEntry[] = [
  { phone: '573001112233', name: 'Ana Pérez', pushname: 'Anita', saved: true },
  { phone: '573004445566', name: null, pushname: 'Carlos', saved: false },
  { phone: '15551234567', name: null, pushname: null, saved: false },
  { phone: '573007778899', name: 'Ya cliente', pushname: null, saved: true }
]

const setup = ({
  contacts = { ok: true, contacts: CONTACTS } as ContactsResult,
  existing = ['3007778899'],
  permissions = { whatsapp: ['read', 'update'], clients: ['read', 'create'] } as Record<string, string[]>,
  session = { remoteSessionId: 'vt_store', ready: true } as Awaited<ReturnType<StoreSessionResolver['managedStoreSession']>>,
  createMany = undefined as ClientDirectoryPort['createMany'] | undefined
} = {}) => {
  const created: NewClientFromWhatsapp[][] = []
  const directory: ClientDirectoryPort = {
    existingPhoneKeys: jest.fn(async () => new Set(existing.map(phone => phoneKey(phone)!))),
    createMany: createMany ?? jest.fn(async (_idStore: string, clients: NewClientFromWhatsapp[]) => { created.push(clients); return clients.length }),
    clientsWithPhone: jest.fn(async () => [])
  }
  const gateway = { listContacts: jest.fn(async () => contacts) } as unknown as WhatsappGatewayPort
  const sessions: StoreSessionResolver = { managedStoreSession: jest.fn(async () => session) }
  const svc = new WhatsappContactImportService({ idStore: 'store-a', userId: 'u1', permissions } as never, gateway, directory, sessions)
  return { svc, created, directory, gateway, sessions }
}

beforeEach(() => { jest.clearAllMocks() })

describe('phoneKey / toClientNumber', () => {
  it('reconoce el mismo celular colombiano escrito de distintas formas', () => {
    expect(phoneKey('3001234567')).toBe('573001234567')
    expect(phoneKey('+57 300 123 4567')).toBe('573001234567')
    expect(phoneKey('573001234567')).toBe('573001234567')
    expect(phoneKey('+1 (555) 123-4567')).toBe('15551234567')
    expect(phoneKey('123')).toBeNull()
    expect(phoneKey(null)).toBeNull()
  })

  it('guarda los colombianos como en el POS y los demás con +', () => {
    expect(toClientNumber('573001234567')).toBe('3001234567')
    expect(toClientNumber('15551234567')).toBe('+15551234567')
  })
})

describe('Contactos del WhatsApp del comercio', () => {
  it('lista los contactos marcando los que ya son clientes (nuevos primero)', async () => {
    const { svc } = setup()
    const result = await svc.contacts()
    expect(result).toMatchObject({ success: true, code: null, message: '4 contactos; 3 aún no son clientes.' })
    expect(result.contacts.map(contact => [contact.displayPhone, contact.alreadyClient])).toEqual([
      ['3001112233', false], ['3004445566', false], ['+15551234567', false], ['3007778899', true]
    ])
  })

  it('sin clients:create no lee la agenda', async () => {
    const { svc, gateway } = setup({ permissions: { whatsapp: ['read', 'update'], clients: ['read'] } })
    await expect(svc.contacts()).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
    await expect(svc.importContacts(['3001112233'])).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
    expect(gateway.listContacts).not.toHaveBeenCalled()
  })

  it('sesión no lista o caída: se informa (nunca una lista vacía como éxito)', async () => {
    const notReady = setup({ session: { remoteSessionId: 'vt_store', ready: false } })
    await expect(notReady.svc.contacts()).resolves.toMatchObject({ success: false, code: 'SENDER_NOT_AVAILABLE', contacts: [] })
    const down = setup({ contacts: { ok: false, reason: 'SERVICE_UNAVAILABLE', message: 'No respondió.' } })
    await expect(down.svc.contacts()).resolves.toEqual({ success: false, code: 'SERVICE_UNAVAILABLE', message: 'No respondió.', contacts: [] })
  })
})

describe('Importar contactos como clientes', () => {
  it('crea solo los elegidos que no son clientes, con el nombre de la agenda o del perfil', async () => {
    const { svc, created } = setup()
    const result = await svc.importContacts(['+57 300 111 2233', '573004445566', '15551234567', '3007778899', '3007778899'])
    expect(result).toEqual({ success: true, code: null, message: '3 clientes creados; 1 ya existían.', created: 3, skipped: 1, invalid: 0 })
    expect(created[0]).toEqual([
      { clientNumber: '3001112233', clientName: 'Ana Pérez' },
      { clientNumber: '3004445566', clientName: 'Carlos' },
      { clientNumber: '+15551234567', clientName: 'Contacto WhatsApp' }
    ])
  })

  it('números que no están en la sesión o no son teléfonos no se crean', async () => {
    const { svc, created } = setup()
    const result = await svc.importContacts(['3009990000', 'abc', '3001112233'])
    expect(result).toMatchObject({ success: true, created: 1, invalid: 2 })
    expect(created[0]).toEqual([{ clientNumber: '3001112233', clientName: 'Ana Pérez' }])
  })

  it('selección vacía o mayor al máximo: INVALID_INPUT sin leer la sesión', async () => {
    const { svc, gateway } = setup()
    await expect(svc.importContacts([])).resolves.toMatchObject({ success: false, code: 'INVALID_INPUT' })
    const many = Array.from({ length: MAX_WHATSAPP_CONTACT_IMPORT + 1 }, (_, i) => `57300${String(i).padStart(7, '0')}`)
    await expect(svc.importContacts(many)).resolves.toMatchObject({ success: false, code: 'INVALID_INPUT' })
    expect(gateway.listContacts).not.toHaveBeenCalled()
  })

  it('si guardar falla no afirma nada creado y no registra datos personales', async () => {
    const { svc } = setup({ createMany: async () => { throw new Error('SQLITE_BUSY') } })
    await expect(svc.importContacts(['3001112233'])).resolves.toMatchObject({ success: false, code: 'SAVE_FAILED', created: 0 })
    expect(logger.LogDanger).toHaveBeenCalledWith(expect.not.stringContaining('3001112233'))
  })

  it('el log de una importación exitosa solo lleva conteos', async () => {
    const { svc } = setup()
    await svc.importContacts(['3001112233'])
    const line = String(logger.LogInfo.mock.calls[0]?.[0])
    expect(line).toContain('importó 1 contactos')
    expect(line).not.toMatch(/3001112233|Ana/)
  })

  it('dos importaciones simultáneas del mismo comercio no duplican clientes', async () => {
    const stored = new Set<string>()
    const directory = {
      existingPhoneKeys: async () => new Set(stored),
      clientsWithPhone: async () => [],
      createMany: async (_idStore: string, clients: NewClientFromWhatsapp[]) => {
        await new Promise(resolve => setTimeout(resolve, 10))
        clients.forEach(client => stored.add(phoneKey(client.clientNumber)!))
        return clients.length
      }
    }
    const make = () => {
      const base = setup()
      return new WhatsappContactImportService({ idStore: 'store-a', userId: 'u1', permissions: { whatsapp: ['update'], clients: ['create'] } } as never, base.gateway, directory, base.sessions)
    }
    const [first, second] = await Promise.all([make().importContacts(['3001112233']), make().importContacts(['3001112233'])])
    expect(first.created + second.created).toBe(1)
    expect(first.skipped + second.skipped).toBe(1)
  })
})
