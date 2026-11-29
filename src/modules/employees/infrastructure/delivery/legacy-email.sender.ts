import type { EmailSenderPort } from '../../domain/ports/invitation-delivery.port'

/**
 * Reuses the existing Gmail/nodemailer transport (api/lib/utils.sendEmail).
 * Loaded lazily so tests and tenants without mail configuration do not
 * import the legacy utilities.
 */
export class LegacyEmailSender implements EmailSenderPort {
  async send ({ to, subject, html }: { to: string, subject: string, html: string }): Promise<void> {
    const utils = await import('../../../../api/lib/utils') as unknown as {
      sendEmail: (input: { to: string, subject: string, html: string }) => Promise<unknown>
    }
    // The legacy helper swallows transport errors and resolves undefined.
    const result = await utils.sendEmail({ to, subject, html })

    if (!result) {
      throw new Error('El servicio de correo no está disponible.')
    }
  }
}
