import {
 type EmailAttachment, EmailNotSentError, type EmailSenderPort
} from './email-sender.port'

/** Failures that can only happen before MAIL FROM. ECONNECTION, ESOCKET and ETIMEDOUT also happen after DATA: unknown. */
const BEFORE_SENDING = new Set(['EDNS', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EAUTH', 'ENOAUTH'])
/** nodemailer reports a refused connection as ESOCKET, but keeps the failed system call. */
const neverSent = (error: unknown): string | null => {
  const { code, syscall } = (error ?? {}) as { code?: unknown, syscall?: unknown }

  if (typeof code !== 'string') return null

  return BEFORE_SENDING.has(code) || syscall === 'connect' || syscall === 'getaddrinfo' ? code : null
}

export interface SmtpConfig {
  host: string
  port: number
  secure: boolean
  user: string
  pass: string
  from: string
}

interface Transport {
  sendMail (input: { from: string, to: string, subject: string, html: string, attachments?: EmailAttachment[] }): Promise<unknown>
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

  async send ({ to, subject, html, attachments }: { to: string, subject: string, html: string, attachments?: EmailAttachment[] }): Promise<void> {
    const transport = await this.getTransport()

    try {
      await transport.sendMail({ from: this.config.from, to, subject, html, ...(attachments?.length ? { attachments } : {}) })
    } catch (error) {
      const code = neverSent(error)

      if (code) throw new EmailNotSentError(`No fue posible enviar el correo (${code}).`)
      // Never log the message body (it may carry one-time links).
      throw new Error(`No fue posible enviar el correo (${error instanceof Error ? error.name : 'SMTP'}).`)
    }
  }
}
