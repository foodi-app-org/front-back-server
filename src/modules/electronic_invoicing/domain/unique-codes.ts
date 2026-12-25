import { createHash } from 'node:crypto'

import type { FiscalEnvironment } from './fiscal-document'
import { ENVIRONMENT_CODE } from './fiscal-document'

/** SHA-384 en hexadecimal minúscula sobre UTF-8 (anexos FE 1.9 §11, DEE 1.0 y DS 1.1). */
const sha384 = (parts: readonly string[]): string => createHash('sha384').update(parts.join(''), 'utf8').digest('hex')
const AMOUNT = /^\d+\.\d{2}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^\d{2}:\d{2}:\d{2}-05:00$/

export interface DocumentCodeInput {
  number: string
  issueDate: string
  issueTime: string
  /** LineExtensionAmount con dos decimales. */
  lineTotal: string
  vat: string
  consumption: string
  ica: string
  /** PayableAmount. */
  total: string
  issuerId: string
  counterpartyId: string
  environment: FiscalEnvironment
}

const check = (input: DocumentCodeInput, amounts: readonly string[]): void => {
  if (!input.number || !input.issuerId || !input.counterpartyId) throw new Error('Faltan datos para el código único')
  if (!DATE.test(input.issueDate) || !TIME.test(input.issueTime)) throw new Error('Fecha u hora inválida para el código único')
  if (!amounts.every(amount => AMOUNT.test(amount))) throw new Error('Importe inválido para el código único')
}
const document = (input: DocumentCodeInput, key: string): string => {
  check(input, [input.lineTotal, input.vat, input.consumption, input.ica, input.total])
  if (!key) throw new Error('Falta la clave del código único')

  return sha384([
    input.number, input.issueDate, input.issueTime, input.lineTotal, '01', input.vat, '04', input.consumption, '03', input.ica,
    input.total, input.issuerId, input.counterpartyId, key, ENVIRONMENT_CODE[input.environment]
  ])
}

/** Factura (01, 02, 04): usa la clave técnica del rango autorizado. */
export const cufe = (input: DocumentCodeInput, technicalKey: string): string => document(input, technicalKey)
/** Notas, tipo 03, documento equivalente y sus ajustes: usa el PIN del software. */
export const cude = (input: DocumentCodeInput, softwarePin: string): string => document(input, softwarePin)

/** Documento soporte y su ajuste: solo IVA; primero el vendedor y luego el adquirente que lo genera. */
export const cuds = (input: DocumentCodeInput, softwarePin: string): string => {
  check(input, [input.lineTotal, input.vat, input.total])
  if (!softwarePin) throw new Error('Falta la clave del código único')

  return sha384([
    input.number, input.issueDate, input.issueTime, input.lineTotal, '01', input.vat, input.total,
    input.counterpartyId, input.issuerId, softwarePin, ENVIRONMENT_CODE[input.environment]
  ])
}

export interface EventCodeInput {
  id: string, issueDate: string, issueTime: string, senderId: string, receiverId: string
  responseCode: string, referencedNumber: string, referencedTypeCode: string
}
/** ApplicationResponse (eventos de recepción 030–034). */
export const eventCude = (input: EventCodeInput, softwarePin: string): string => sha384([
  input.id, input.issueDate, input.issueTime, input.senderId, input.receiverId, input.responseCode,
  input.referencedNumber, input.referencedTypeCode, softwarePin
])

export const softwareSecurityCode = (softwareId: string, softwarePin: string, documentNumber: string): string => {
  if (!softwareId || !softwarePin || !documentNumber) throw new Error('Faltan datos para la huella del software')

  return sha384([softwareId, softwarePin, documentNumber])
}

export const verificationUrl = (code: string, environment: FiscalEnvironment): string =>
  `https://catalogo-vpfe${environment === 'TEST' ? '-hab' : ''}.dian.gov.co/document/searchqr?documentkey=${code}`
