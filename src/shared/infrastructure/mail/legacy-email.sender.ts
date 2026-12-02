import type { EmailSenderPort } from './email-sender.port'

/** Loads the legacy Gmail OAuth transport only when sending a message. */
export class LegacyEmailSender implements EmailSenderPort {
  async send ({ to, subject, html }: { to: string, subject: string, html: string }): Promise<void> {
    const { sendEmail } = await import('./legacy-gmail.transport')
    // The legacy helper swallows transport errors and resolves undefined.
    const result = await sendEmail({ to, subject, html })

    if (!result) {
      throw new Error('El servicio de correo no está disponible.')
    }
  }
}
