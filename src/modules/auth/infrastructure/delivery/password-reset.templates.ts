import type { ResetMailTemplates } from '../../application/use-cases/password-reset.use-case'
import { BRAND_NAME } from '@shared/constants/brand'

const escapeHtml = (value: string): string => value
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;')

const layout = (body: string): string => `<!doctype html>
<html lang="es"><body style="margin:0;padding:24px;background:#f5f5f5;font-family:Arial,sans-serif;color:#282828">
  <table role="presentation" width="100%" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px"><tr><td>${body}</td></tr></table>
</body></html>`

export const passwordResetTemplates: ResetMailTemplates = {
  resetLink: ({ name, url, expiresMinutes }) => ({
    subject: `Crea o restablece tu contraseña de ${BRAND_NAME}`,
    html: layout(`
      <h1 style="font-size:20px;margin:0 0 16px">Hola ${escapeHtml(name || '')}</h1>
      <p style="font-size:15px;line-height:1.5;margin:0 0 16px">Recibimos una solicitud para crear o restablecer la contraseña de tu cuenta.</p>
      <p style="margin:24px 0"><a href="${escapeHtml(url)}" style="background:#ea1d2c;color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:6px;display:inline-block;font-weight:bold">Crear nueva contraseña</a></p>
      <p style="font-size:13px;color:#717171;line-height:1.5;margin:0">El enlace vence en ${expiresMinutes} minutos y solo puede usarse una vez. Si no lo pediste, ignora este correo: tu contraseña no cambiará.</p>`)
  }),
  passwordChanged: ({ name }) => ({
    subject: `Tu contraseña de ${BRAND_NAME} cambió`,
    html: layout(`
      <h1 style="font-size:20px;margin:0 0 16px">Hola ${escapeHtml(name || '')}</h1>
      <p style="font-size:15px;line-height:1.5;margin:0">Tu contraseña se actualizó y cerramos las sesiones abiertas en tus dispositivos. Si no fuiste tú, restablécela de inmediato y contacta al soporte.</p>`)
  })
}
