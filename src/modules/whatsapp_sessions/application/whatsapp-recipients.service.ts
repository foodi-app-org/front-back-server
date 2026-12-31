import { GraphQLError } from 'graphql'

import type { StoreMembership } from '../../../shared/infrastructure/authorization/access-resolver'
import { hasPermission } from '../../../shared/infrastructure/authorization/permission-catalog'
import {
 type ClientDirectoryPort, isSendableKey, phoneKey, toClientNumber
} from '../domain/client-directory.port'
import type { WhatsappGatewayPort } from '../domain/whatsapp-gateway.port'
import {
 type ContactsFailure, readStoreContacts, type StoreSessionResolver
} from './whatsapp-contact-import.service'

export type WhatsappRecipientSource = 'CLIENTS' | 'WHATSAPP'

export const DEFAULT_RECIPIENT_LIMIT = 200
/** Same bound as a campaign. */
export const MAX_RECIPIENT_LIMIT = 1000

export interface WhatsappRecipient {
  /** Stable within its source (client id or WhatsApp number). */
  id: string
  name: string | null
  /** As people read it (national format for Colombian mobiles). */
  displayPhone: string
  /** What the send operations receive (+57…); null when it cannot be sent to. */
  phone: string | null
  sendable: boolean
  /** WhatsApp source: saved in the phone's address book (false: only a chat). */
  saved: boolean | null
}

export interface WhatsappRecipientsOutcome {
  success: boolean
  code: ContactsFailure | null
  message: string
  recipients: WhatsappRecipient[]
  /** More matches exist than `limit`: refine the search. */
  truncated: boolean
}

const forbidden = (message: string): never => {
  throw new GraphQLError(message, { extensions: { code: 'FORBIDDEN' } })
}
const normalize = (value: string): string => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const recipientFor = (id: string, name: string | null, rawPhone: string, saved: boolean | null): WhatsappRecipient => {
  const key = phoneKey(rawPhone)
  const sendable = isSendableKey(key)

  return { id, name, displayPhone: key ? toClientNumber(key) : rawPhone, phone: sendable ? `+${key}` : null, sendable, saved }
}

/**
 * People a manager can pick as recipients of a message or campaign: the
 * store's clients or the contacts of its WhatsApp. Read on demand; nothing
 * is stored. Sending still goes through the usual send operations and their
 * validations and limits.
 */
export class WhatsappRecipientsService {
  constructor (
    private readonly access: StoreMembership,
    private readonly gateway: WhatsappGatewayPort,
    private readonly clients: ClientDirectoryPort,
    private readonly sessions: StoreSessionResolver
  ) {}

  async search (source: WhatsappRecipientSource, search = '', limit = DEFAULT_RECIPIENT_LIMIT): Promise<WhatsappRecipientsOutcome> {
    const bounded = Math.min(MAX_RECIPIENT_LIMIT, Math.max(1, Math.trunc(limit) || DEFAULT_RECIPIENT_LIMIT))
    const term = search.trim().slice(0, 80)

    return source === 'CLIENTS' ? await this.fromClients(term, bounded) : await this.fromWhatsapp(term, bounded)
  }

  private async fromClients (term: string, limit: number): Promise<WhatsappRecipientsOutcome> {
    // Same gate as sending (whoever manages the store's WhatsApp), plus reading clients.
    if (!hasPermission(this.access.permissions, 'whatsapp', 'update')) forbidden('No tienes permiso para enviar mensajes desde el WhatsApp del comercio.')
    if (!hasPermission(this.access.permissions, 'clients', 'read')) forbidden('No tienes permiso para ver los clientes.')
    const needle = normalize(term)
    const digits = term.replace(/\D/g, '')
    const matches = (await this.clients.clientsWithPhone(this.access.idStore))
      .filter(row => !needle || normalize(row.name).includes(needle) || (digits.length >= 3 && row.clientNumber.replace(/\D/g, '').includes(digits)))
      .sort((a, b) => (a.name || '\uffff').localeCompare(b.name || '\uffff', 'es'))
    const recipients = matches.slice(0, limit).map(row => recipientFor(row.id, row.name || null, row.clientNumber, null))

    return { success: true, code: null, message: '', recipients, truncated: matches.length > limit }
  }

  private async fromWhatsapp (term: string, limit: number): Promise<WhatsappRecipientsOutcome> {
    const read = await readStoreContacts(this.sessions, this.gateway)

    if (!read.ok) return { success: false, code: read.code, message: read.message, recipients: [], truncated: false }
    const needle = normalize(term)
    const digits = term.replace(/\D/g, '')
    const matches = read.contacts
      .filter(contact => !needle ||
        normalize(contact.name ?? contact.pushname ?? '').includes(needle) ||
        (digits.length >= 3 && contact.phone.includes(digits)))
      .sort((a, b) => Number(b.saved) - Number(a.saved) ||
        (a.name ?? a.pushname ?? '￿').localeCompare(b.name ?? b.pushname ?? '￿', 'es'))
    const recipients = matches.slice(0, limit).map(contact => recipientFor(contact.phone, contact.name ?? contact.pushname, contact.phone, contact.saved))

    return { success: true, code: null, message: '', recipients, truncated: matches.length > limit }
  }
}
