import { EmailNotSentError } from '@shared/infrastructure/mail/email-sender.port'

import { emailOf } from '../domain/email'
import {
 CONTINGENCY_TYPE_CODE, type FiscalDocument, TYPE_CODE
} from '../domain/fiscal-document'
import { deliverable, pendingContingency } from '../domain/lifecycle'
import { CredentialError, type StoredDocument } from '../domain/ports'
import { fiscalRepresentation } from './representation'

export type DeliverySource = 'AUTO' | 'MANUAL'
/** SENDING que no terminó: el proceso murió y el resultado se desconoce. No se reenvía solo. */
export type DeliveryStatus = 'SENDING' | 'SENT' | 'FAILED' | 'SKIPPED'
/** NOT_SENT: el correo no está disponible y es seguro que nada salió; queda registrado como FAILED. */
export type DeliveryResult = DeliveryStatus | 'NOT_SENT'
export interface FiscalDelivery { id: string, documentId: string, source: DeliverySource, recipient: string, status: DeliveryStatus, message: string | null, attempts: number, nextAttemptAtMs: number | null, createdAtMs: number, endedAtMs: number | null }
export interface NewDelivery { documentId: string, source: DeliverySource, recipient: string, status: DeliveryStatus, message?: string }
export class DeliveryError extends Error { constructor (readonly code: string, message: string) { super(message) } }

export interface DeliveryDeps {
  document: (id: string) => Promise<StoredDocument | null>
  /** Null si la entrega automática ya existe y no le toca repetirse, o si una persona ya lo envió a ese correo. */
  open: (row: NewDelivery, actorId: string) => Promise<{ id: string, attempts: number } | null>
  /** `retryInMs`: espera hasta el siguiente intento automático; null si no habrá otro. */
  close: (id: string, status: DeliveryStatus, message: string | null, retryInMs: number | null) => Promise<void>
  /** ZIP con el contenedor firmado. */
  container: (document: StoredDocument) => Promise<{ fileName: string, content: Buffer }>
  mailReady: () => boolean
  /** Correo actual del comercio, el único destino de un documento de pruebas. */
  issuerEmail: () => Promise<string | null>
  send: (mail: { to: string, subject: string, html: string, attachments: Array<{ filename: string, content: Buffer }> }) => Promise<void>
}

/** Límite del anexo (§9.1). */
const MAX_BYTES = 2 * 1024 * 1024
const field = (value: string): string => value.replace(/[;\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
const html = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Asunto reglado: NIT;nombre;número;código del tipo;nombre comercial (anexo FE §9.1). */
export function emailSubject (stored: StoredDocument): string {
  const { issuer, type } = stored.snapshot

  return [issuer.documentNumber, issuer.legalName, stored.fullNumber, stored.contingency ? CONTINGENCY_TYPE_CODE : TYPE_CODE[type], issuer.tradeName ?? issuer.legalName].map(field).join(';')
}

export function emailBody (stored: StoredDocument): string {
  const view = fiscalRepresentation(stored)
  const row = (label: string, value: string): string => `<tr><td style="padding:4px 12px 4px 0;color:#555">${html(label)}</td><td style="padding:4px 0">${html(value)}</td></tr>`

  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;max-width:560px"><p>${html(view.issuer.tradeName ?? view.issuer.name)} te envía este documento electrónico.</p><table style="border-collapse:collapse">` +
    row('Documento', view.title) + row('Número', view.number) + row('Fecha', `${view.issueDate} ${view.issueTime.slice(0, 8)}`) + row('Total', `COP ${view.total}`) + row('Estado', view.notice) +
    `</table><p style="word-break:break-all"><strong>${html(view.codeName)}:</strong> ${html(view.code)}</p><p><a href="${html(view.verificationUrl)}">Verificar en la DIAN</a></p>` +
    `<p>${pendingContingency(stored) ? 'Se expidió en contingencia: la DIAN aún no lo ha validado. El archivo adjunto contiene el documento firmado, sin esa validación.' : 'El archivo adjunto contiene el documento firmado y la validación de la DIAN.'} Consérvalo como soporte.</p></div>`
}

export const customerEmail = (document: Pick<FiscalDocument, 'counterparty'>): string | null => emailOf(document.counterparty.email)

const MINUTE = 60_000
/** Espera antes de cada nuevo intento automático; la última se repite hasta que se cierra la ventana de entrega. */
const RETRY_IN_MS = [5 * MINUTE, 30 * MINUTE, 60 * MINUTE, 120 * MINUTE]
const text = (error: unknown): string => (error instanceof Error ? error.message : 'No se pudo enviar el correo').slice(0, 300)

/** Causa del equipo y no del documento: ninguna otra entrega saldría ahora. */
export const stopsDelivery = (error: unknown): boolean => error instanceof CredentialError || (error instanceof DeliveryError && error.code === 'MAIL_NOT_CONFIGURED')

/**
 * Entrega al adquiriente por correo. Cada intento queda registrado antes de salir. Solo se repite solo cuando es seguro
 * que no salió nada; con un resultado desconocido decide una persona.
 */
export class FiscalDeliveryService {
  constructor (private readonly deps: DeliveryDeps) {}

  /** `registeredOnly`: quien pide el envío no puede ver el documento firmado, así que no elige el destino. */
  async send (documentId: string, recipient: string | null, source: DeliverySource, actorId: string, registeredOnly = false): Promise<DeliveryResult> {
    const auto = source === 'AUTO'
    const document = await this.deps.document(documentId)

    if (!document) throw new DeliveryError('DOCUMENT_NOT_FOUND', 'El documento no existe o no pertenece a este comercio')
    const written = document.snapshot.counterparty.email?.trim() ?? ''
    const registered = customerEmail(document.snapshot)

    if (auto && !written) return this.skip(documentId, actorId)
    const asked = recipient === null ? registered : emailOf(recipient)

    if (registeredOnly && (!registered || asked?.toLowerCase() !== registered.toLowerCase())) throw new DeliveryError('RECIPIENT_NOT_ALLOWED', registered ? 'Solo puedes enviarlo al correo registrado en el documento' : 'El documento no tiene un correo registrado y no tienes permiso para elegir otro')
    const to = registeredOnly ? registered : asked

    // Sin saber qué versión validó la DIAN, una persona decide si se entrega.
    if (auto && (document.status !== 'ACCEPTED' || document.versionUnconfirmed)) return 'SKIPPED'
    // Lo que le falta al documento no se arregla repitiendo: la entrega automática lo deja a la vista y sigue con otros.
    const refuse = async (error: unknown): Promise<DeliveryResult> => {
      if (!auto || stopsDelivery(error)) throw error

      return this.fail(documentId, to ?? written, text(error), actorId)
    }

    if (!to) return refuse(new DeliveryError('EMAIL', auto ? 'El correo registrado del cliente no es válido' : 'Escribe un correo válido'))
    if (!deliverable(document)) throw new DeliveryError('NOT_ACCEPTED', 'El documento se envía cuando la DIAN lo valide')
    // Un documento de habilitación no tiene validez: no puede llegarle a un cliente.
    if (document.environment === 'TEST' && to.toLowerCase() !== (await this.deps.issuerEmail())?.trim().toLowerCase()) throw new DeliveryError('TEST_RECIPIENT', 'En pruebas solo se puede enviar al correo del comercio, el de sus datos fiscales')
    if (!this.deps.mailReady()) throw new DeliveryError('MAIL_NOT_CONFIGURED', 'Este equipo no tiene configurado el envío de correo. Descarga el archivo para el cliente y envíalo tú')
    let file: { fileName: string, content: Buffer }

    try { file = await this.deps.container(document) } catch (error) { return refuse(error) }
    if (file.content.length > MAX_BYTES) return refuse(new DeliveryError('TOO_LARGE', 'El archivo supera los 2 MB que admite la entrega por correo'))
    const opened = await this.deps.open({ documentId, source, recipient: to, status: 'SENDING' }, actorId)

    if (!opened) return 'SKIPPED'
    try {
      await this.deps.send({ to, subject: emailSubject(document), html: emailBody(document), attachments: [{ filename: file.fileName, content: file.content }] })
    } catch (error) {
      const notSent = error instanceof EmailNotSentError

      await this.deps.close(opened.id, 'FAILED', text(error), auto && notSent ? RETRY_IN_MS[Math.min(opened.attempts, RETRY_IN_MS.length) - 1] : null)

      return notSent ? 'NOT_SENT' : 'FAILED'
    }
    await this.deps.close(opened.id, 'SENT', null, null)

    return 'SENT'
  }

  /** Deja de intentar una entrega automática que nunca pudo salir: queda a la vista con el motivo. */
  async expire (documentId: string, reason: string, actorId: string): Promise<DeliveryResult> {
    // Un documento que no se puede leer tampoco se puede volver a intentar.
    const written = await this.deps.document(documentId).then(document => document?.snapshot.counterparty.email?.trim() ?? '', () => null)

    return written === '' ? this.skip(documentId, actorId) : this.fail(documentId, written ?? '', reason, actorId)
  }

  private async skip (documentId: string, actorId: string): Promise<DeliveryResult> {
    await this.deps.open({ documentId, source: 'AUTO', recipient: '', status: 'SKIPPED' }, actorId)

    return 'SKIPPED'
  }

  private async fail (documentId: string, recipient: string, message: string, actorId: string): Promise<DeliveryResult> {
    return await this.deps.open({ documentId, source: 'AUTO', recipient: recipient.slice(0, 200), status: 'FAILED', message: message.slice(0, 300) }, actorId) ? 'FAILED' : 'SKIPPED'
  }
}
