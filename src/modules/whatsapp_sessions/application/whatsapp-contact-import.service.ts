import { GraphQLError } from 'graphql'

import type { StoreMembership } from '../../../shared/infrastructure/authorization/access-resolver'
import { hasPermission } from '../../../shared/infrastructure/authorization/permission-catalog'
import { LogDanger, LogInfo } from '../../../shared/utils/logger.utils'
import {
  type ClientDirectoryPort,
  type NewClientFromWhatsapp,
  phoneKey,
  toClientNumber,
  type WhatsappAddressBookEntry
} from '../domain/client-directory.port'
import type { ContactsResult, WhatsappGatewayPort } from '../domain/whatsapp-gateway.port'

export const MAX_WHATSAPP_CONTACT_IMPORT = 2000
export const WHATSAPP_CONTACT_DEFAULT_NAME = 'Contacto WhatsApp'

export interface WhatsappContactView extends WhatsappAddressBookEntry {
  /** As it would be stored in the clients table. */
  displayPhone: string
  alreadyClient: boolean
}

export type ContactsFailure = Extract<ContactsResult, { ok: false }>['reason'] | 'SENDER_NOT_AVAILABLE'

export interface WhatsappContactsOutcome {
  success: boolean
  code: ContactsFailure | null
  message: string
  contacts: WhatsappContactView[]
}

export interface WhatsappContactImportOutcome {
  success: boolean
  code: ContactsFailure | 'INVALID_INPUT' | 'SAVE_FAILED' | null
  message: string
  created: number
  /** Already clients of the store: left untouched. */
  skipped: number
  /** Not a phone, or not among the session's contacts. */
  invalid: number
}

/** Minimal view of the sessions service this use case needs. */
export interface StoreSessionResolver {
  managedStoreSession: (forbiddenMessage: string) => Promise<{ remoteSessionId: string, ready: boolean } | { remoteSessionId: null, message: string }>
}

export type StoreContactsRead = { ok: true, contacts: WhatsappAddressBookEntry[] } | { ok: false, code: ContactsFailure, message: string }

/** Contacts of the store's session, for whoever manages it (FORBIDDEN otherwise). Never stored. */
export const readStoreContacts = async (sessions: StoreSessionResolver, gateway: WhatsappGatewayPort): Promise<StoreContactsRead> => {
  const session = await sessions.managedStoreSession('No tienes permiso para leer los contactos del WhatsApp del comercio.')

  if (session.remoteSessionId === null) return { ok: false, code: 'SENDER_NOT_AVAILABLE', message: session.message }
  if (!session.ready) return { ok: false, code: 'SENDER_NOT_AVAILABLE', message: 'El WhatsApp del comercio no está conectado.' }
  const result = await gateway.listContacts(session.remoteSessionId)

  return result.ok ? result : { ok: false, code: result.reason, message: result.message }
}

/** One import at a time per store: the clients table has no unique phone constraint. */
const importsInFlight = new Map<string, Promise<unknown>>()
const serialized = async <T>(key: string, task: () => Promise<T>): Promise<T> => {
  const previous = importsInFlight.get(key) ?? Promise.resolve()
  const run = previous.catch(() => undefined).then(task)

  importsInFlight.set(key, run)
  try {
    return await run
  } finally {
    if (importsInFlight.get(key) === run) importsInFlight.delete(key)
  }
}
const byName = (a: WhatsappContactView, b: WhatsappContactView): number =>
  Number(a.alreadyClient) - Number(b.alreadyClient) ||
  Number(b.saved) - Number(a.saved) ||
  (a.name ?? a.pushname ?? '￿').localeCompare(b.name ?? b.pushname ?? '￿', 'es')

/**
 * Imports people from the store's WhatsApp as clients. Contacts are read on
 * demand and never stored; only the ones the manager selects become clients.
 */
export class WhatsappContactImportService {
  constructor (
    private readonly access: StoreMembership,
    private readonly gateway: WhatsappGatewayPort,
    private readonly clients: ClientDirectoryPort,
    private readonly sessions: StoreSessionResolver
  ) {}

  private requireClientCreation (): void {
    if (!hasPermission(this.access.permissions, 'clients', 'create')) {
      throw new GraphQLError('No tienes permiso para crear clientes.', { extensions: { code: 'FORBIDDEN' } })
    }
  }

  private async readContacts (): Promise<StoreContactsRead> {
    return await readStoreContacts(this.sessions, this.gateway)
  }

  async contacts (): Promise<WhatsappContactsOutcome> {
    this.requireClientCreation()
    const read = await this.readContacts()

    if (!read.ok) return { success: false, code: read.code, message: read.message, contacts: [] }

    const existing = await this.clients.existingPhoneKeys(this.access.idStore)
    const contacts = read.contacts.map((contact): WhatsappContactView => {
      const key = phoneKey(contact.phone)

      return { ...contact, displayPhone: key ? toClientNumber(key) : contact.phone, alreadyClient: key ? existing.has(key) : false }
    }).sort(byName)
    const fresh = contacts.filter(contact => !contact.alreadyClient).length

    return { success: true, code: null, message: `${contacts.length} contactos; ${fresh} aún no son clientes.`, contacts }
  }

  async importContacts (phones: string[]): Promise<WhatsappContactImportOutcome> {
    this.requireClientCreation()
    const result = (patch: Partial<WhatsappContactImportOutcome>): WhatsappContactImportOutcome =>
      ({ success: false, code: null, message: '', created: 0, skipped: 0, invalid: 0, ...patch })
    const keys = new Set<string>()
    let invalid = 0

    for (const phone of phones) {
      const key = phoneKey(phone)

      if (key) keys.add(key)
      else invalid++
    }
    if (keys.size === 0 || keys.size > MAX_WHATSAPP_CONTACT_IMPORT) {
      return result({ code: 'INVALID_INPUT', message: `Selecciona entre 1 y ${MAX_WHATSAPP_CONTACT_IMPORT} contactos.`, invalid })
    }

    // Only people really present in the session: the mutation cannot create arbitrary clients.
    const read = await this.readContacts()

    if (!read.ok) return result({ code: read.code, message: read.message })
    const available = new Map<string, WhatsappAddressBookEntry>()

    for (const contact of read.contacts) {
      const key = phoneKey(contact.phone)

      if (key) available.set(key, contact)
    }

    const idStore = this.access.idStore

    return await serialized(idStore, async () => {
      const existing = await this.clients.existingPhoneKeys(idStore)
      const toCreate: NewClientFromWhatsapp[] = []
      let skipped = 0
      let notInSession = 0

      for (const key of keys) {
        const contact = available.get(key)

        if (!contact) { notInSession++; continue }
        if (existing.has(key)) { skipped++; continue }
        toCreate.push({ clientNumber: toClientNumber(key), clientName: contact.name ?? contact.pushname ?? WHATSAPP_CONTACT_DEFAULT_NAME })
      }
      const totalInvalid = invalid + notInSession
      let created: number

      try {
        created = await this.clients.createMany(idStore, toCreate)
      } catch (error) {
        LogDanger(`[whatsapp] importación de contactos fallida en ${idStore}: ${error instanceof Error ? error.message : String(error)}`)

        return result({ code: 'SAVE_FAILED', message: 'No se pudieron guardar los clientes; no se creó ninguno. Inténtalo de nuevo.', skipped, invalid: totalInvalid })
      }
      // Counts only: phones and names are personal data and stay out of logs.
      LogInfo(`[whatsapp] ${this.access.userId} importó ${created} contactos como clientes en ${idStore} (${skipped} ya existían, ${totalInvalid} inválidos)`)

      return result({
        success: true,
        message: `${created} clientes creados; ${skipped} ya existían${totalInvalid ? `; ${totalInvalid} no se pudieron importar` : ''}.`,
        created,
        skipped,
        invalid: totalInvalid
      })
    })
  }
}
