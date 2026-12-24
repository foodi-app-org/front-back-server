import type { InvitationMessage } from '../../domain/ports/invitation-delivery.port'
import { BRAND_NAME } from '@shared/constants/brand'

// es-CO ends with "p. m."; trailing dots are trimmed so sentences can follow.
const formatDate = (date: Date): string => new Intl.DateTimeFormat('es-CO', {
  dateStyle: 'long',
  timeStyle: 'short',
  timeZone: 'America/Bogota'
}).format(date).replace(/\.+$/, '')

const escapeHtml = (value: string): string => value
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;')

export const whatsappInvitationText = (message: InvitationMessage): string => [
  `Hola ${message.employeeName} 👋`,
  `${message.storeName} te invitó a unirte como *${message.roleName}* en ${BRAND_NAME}.`,
  '',
  '👉 *Activa tu acceso aquí:*',
  message.url,
  '',
  `⏳ El enlace es de un solo uso y vence el ${formatDate(message.expiresAt)}.`,
  'Si no esperabas esta invitación, ignora este mensaje.'
].join('\n')

export const emailInvitationSubject = (message: InvitationMessage): string =>
  `${message.storeName} te invitó a ${BRAND_NAME}`

export const emailInvitationHtml = (message: InvitationMessage): string => {
  const name = escapeHtml(message.employeeName)
  const store = escapeHtml(message.storeName)
  const role = escapeHtml(message.roleName)
  const url = escapeHtml(message.url)

  return `<!doctype html>
<html lang="es"><body style="margin:0;padding:24px;background:#f5f5f5;font-family:Arial,sans-serif;color:#282828">
  <table role="presentation" width="100%" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px">
    <tr><td>
      <h1 style="font-size:20px;margin:0 0 16px">Hola ${name}</h1>
      <p style="font-size:15px;line-height:1.5;margin:0 0 16px"><strong>${store}</strong> te invitó a unirte como <strong>${role}</strong> en ${BRAND_NAME}.</p>
      <p style="margin:24px 0"><a href="${url}" style="background:#ea1d2c;color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:6px;display:inline-block;font-weight:bold">Activar mi acceso</a></p>
      <p style="font-size:13px;color:#717171;line-height:1.5;margin:0">El enlace vence el ${escapeHtml(formatDate(message.expiresAt))} y solo puede usarse una vez. Si no esperabas esta invitación, ignora este correo.</p>
    </td></tr>
  </table>
</body></html>`
}
