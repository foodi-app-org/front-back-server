import type { EmailSenderPort } from './email-sender.port'

export interface SmtpConfig {
  host: string
  port: number
  secure: boolean
  user: string
  pass: string
  from: string
}

interface Transport {
  sendMail (input: { from: string, to: string, subject: string, html: string }): Promise<unknown>
}

/**
 * Generic SMTP sender (Brevo, Resend, Gmail with app password, any relay).
 * The transport is created lazily and reused.
 */
export class SmtpEmailSender implements EmailSenderPort {
  private transport: Promise<Transport> | null = null

  constructor (
    private readonly config: SmtpConfig,
    private readonly createTransport?: (config: SmtpConfig) => Transport
  ) {}

  private async getTransport (): Promise<Transport> {
    if (!this.transport) {
      this.transport = (async () => {
        if (this.createTransport) return this.createTransport(this.config)
        const nodemailer = await import('nodemailer') as unknown as {
          default?: { createTransport: (options: unknown) => Transport }
          createTransport?: (options: unknown) => Transport
        }
        const create = nodemailer.createTransport ?? nodemailer.default?.createTransport
        if (!create) throw new Error('nodemailer no disponible')
        return create({
          host: this.config.host,
          port: this.config.port,
          secure: this.config.secure,
          auth: { user: this.config.user, pass: this.config.pass },
          connectionTimeout: 10_000,
          greetingTimeout: 10_000
        })
      })()
    }
    return await this.transport
  }

  async send ({ to, subject, html }: { to: string, subject: string, html: string }): Promise<void> {
    const transport = await this.getTransport()
    try {
      await transport.sendMail({ from: this.config.from, to, subject, html })
    } catch (error) {
      // Never log the message body (it may carry one-time links).
      throw new Error(`No fue posible enviar el correo (${error instanceof Error ? error.name : 'SMTP'}).`)
    }
  }
}
