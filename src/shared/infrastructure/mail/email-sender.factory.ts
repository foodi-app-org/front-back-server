import { BRAND_NAME } from '@shared/constants/brand'

import type { EmailSenderPort } from './email-sender.port'
import { LegacyEmailSender } from './legacy-email.sender'
import { type SmtpConfig, SmtpEmailSender } from './smtp-email.sender'

/** Known SMTP relays: only credentials (and sender) are needed for them. */
const PRESETS: Record<string, { host: string, port: number, secure: boolean, user?: string }> = {
  brevo: { host: 'smtp-relay.brevo.com', port: 587, secure: false },
  resend: { host: 'smtp.resend.com', port: 465, secure: true, user: 'resend' },
  gmail: { host: 'smtp.gmail.com', port: 465, secure: true }
}

type Env = Record<string, string | undefined>

/**
 * MAIL_PROVIDER = brevo | resend | gmail | smtp | legacy (default: smtp when
 * SMTP_HOST/SMTP_PASS exist, otherwise the legacy Gmail OAuth transport).
 *
 *   SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, MAIL_FROM
 */
export const resolveSmtpConfig = (env: Env = process.env): SmtpConfig | null => {
  const provider = (env.MAIL_PROVIDER ?? '').trim().toLowerCase()

  if (provider === 'legacy') return null

  const preset = PRESETS[provider]
  const host = env.SMTP_HOST?.trim() || preset?.host
  const pass = env.SMTP_PASS?.trim()
  const user = env.SMTP_USER?.trim() || preset?.user

  if (!host || !pass || !user) return null

  const port = Number(env.SMTP_PORT ?? preset?.port ?? 587)
  const secure = env.SMTP_SECURE !== undefined ? env.SMTP_SECURE === 'true' : (preset?.secure ?? port === 465)
  const from = env.MAIL_FROM?.trim() || (user.includes('@') ? `${BRAND_NAME} <${user}>` : '')

  if (!from) return null

  return { host, port, secure, user, pass, from }
}

/** Whether outgoing mail has credentials. Screens use it to offer another way instead of a send that must fail. */
export const isEmailConfigured = (env: Env = process.env): boolean =>
  resolveSmtpConfig(env) !== null || Boolean(env.CLIENT_ID && env.CLIENT_SECRET && env.REFRESH_TOKEN && env.EMAIL_TRANSPORT_ACCESS)

let shared: EmailSenderPort | null = null

export const createEmailSender = (env: Env = process.env): EmailSenderPort => {
  const smtp = resolveSmtpConfig(env)

  return smtp ? new SmtpEmailSender(smtp) : new LegacyEmailSender()
}

/** Process-wide sender (invitations, password resets, security notices). */
export const getEmailSender = (): EmailSenderPort => {
  shared ??= createEmailSender()

  return shared
}
