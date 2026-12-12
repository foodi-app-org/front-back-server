import type { ClientProfilePatch } from '../../domain/entities/clients.entity'

export interface ClientProfileInput {
  clientName?: string | null
  clientLastName?: string | null
  clientAddress?: string | null
  clientNumber?: string | null
  ccClient?: string | null
  gender?: number | null
}

export type ClientProfileValidation =
  | { valid: true, value: ClientProfilePatch }
  | { valid: false, errors: string[] }

const NAME_MAX = 100
const ADDRESS_MAX = 500
const PHONE_MAX = 30
const DOCUMENT_MAX = 30

const PHONE_PATTERN = /^[0-9+()\-\s]*$/
const DOCUMENT_PATTERN = /^[0-9A-Za-z.\-]*$/
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/

/** Recorta, colapsa espacios y convierte vacíos en null. */
export const cleanText = (value: string | null | undefined): string | null => {
  const cleaned = (value ?? '').replace(/\s+/g, ' ').trim()
  return cleaned.length > 0 ? cleaned : null
}

/**
 * Valida y normaliza el perfil de un cliente. Función pura: sin acceso a datos.
 * Reglas: nombre obligatorio; documento y teléfono con caracteres acotados; género 0/1/2.
 */
export const validateClientProfile = (input: ClientProfileInput): ClientProfileValidation => {
  const errors: string[] = []

  const clientName = cleanText(input.clientName)
  const clientLastName = cleanText(input.clientLastName)
  const clientAddress = cleanText(input.clientAddress)
  const clientNumber = cleanText(input.clientNumber)
  const ccClient = cleanText(input.ccClient)
  const gender = input.gender ?? 0

  if (!clientName) errors.push('El nombre es obligatorio')
  if (clientName && clientName.length > NAME_MAX) errors.push(`El nombre no puede superar ${NAME_MAX} caracteres`)
  if (clientLastName && clientLastName.length > NAME_MAX) errors.push(`El apellido no puede superar ${NAME_MAX} caracteres`)
  if (clientAddress && clientAddress.length > ADDRESS_MAX) errors.push(`El comentario no puede superar ${ADDRESS_MAX} caracteres`)

  if (clientNumber && (clientNumber.length > PHONE_MAX || !PHONE_PATTERN.test(clientNumber))) {
    errors.push('El teléfono solo admite dígitos, +, paréntesis, guiones y espacios')
  }
  if (ccClient && (ccClient.length > DOCUMENT_MAX || !DOCUMENT_PATTERN.test(ccClient))) {
    errors.push('El documento solo admite letras, dígitos, puntos y guiones')
  }

  const textFields = [clientName, clientLastName, clientAddress, clientNumber, ccClient]
  if (textFields.some(value => value !== null && CONTROL_CHARS.test(value))) {
    errors.push('El texto contiene caracteres no permitidos')
  }

  if (![0, 1, 2].includes(gender)) errors.push('El género no es válido')

  if (errors.length > 0 || !clientName) {
    return { valid: false, errors }
  }

  return {
    valid: true,
    value: { clientName, clientLastName, clientAddress, clientNumber, ccClient, gender }
  }
}
