/** Contact from the store's WhatsApp offered for import (read-only snapshot). */
export interface WhatsappAddressBookEntry {
  /** Digits with country code, as WhatsApp identifies the account. */
  phone: string
  name: string | null
  pushname: string | null
  saved: boolean
}

export interface NewClientFromWhatsapp {
  /** Number as stored in the clients table (see `toClientNumber`). */
  clientNumber: string
  clientName: string
}

/**
 * The store's client directory, as the WhatsApp import needs it. Keeps the
 * WhatsApp module independent from how clients are persisted.
 */
export interface ClientDirectoryPort {
  /** Phone keys (see `phoneKey`) of the store's active clients. */
  existingPhoneKeys: (idStore: string) => Promise<Set<string>>
  /** Creates all clients or none. @returns How many were created. */
  createMany: (idStore: string, clients: NewClientFromWhatsapp[]) => Promise<number>
  /**
   * Active clients of the store that have a number (id, full name, number
   * only). Filtered in memory by the caller: accent-insensitive search is not
   * portable across SQLite and PostgreSQL.
   */
  clientsWithPhone: (idStore: string) => Promise<ClientRecipientRow[]>
}

export interface ClientRecipientRow {
  id: string
  name: string
  clientNumber: string
}

/** The service only delivers to Colombian mobiles (57 + 10 digits starting with 3). */
export const isSendableKey = (key: string | null): key is string => key !== null && /^573\d{9}$/.test(key)

const COLOMBIA = '57'

/**
 * Comparable key for a phone however it was typed: digits only, Colombian
 * mobiles always with 57 ("3001234567", "+57 300 123 4567" → "573001234567").
 * @returns null when it cannot be a phone number.
 */
export const phoneKey = (raw: string | null | undefined): string | null => {
  const digits = (raw ?? '').replace(/\D/g, '')

  if (digits.length === 10 && digits.startsWith('3')) return `${COLOMBIA}${digits}`

  return digits.length >= 7 && digits.length <= 15 ? digits : null
}

/** How an imported number is stored: Colombian mobiles in national format (as typed in the POS), others with "+". */
export const toClientNumber = (key: string): string =>
  key.length === 12 && key.startsWith(`${COLOMBIA}3`) ? key.slice(2) : `+${key}`
