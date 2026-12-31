/** @jest-environment node */
import { BRAND_NAME } from '@shared/constants/brand'

import { createEmailSender, resolveSmtpConfig } from './email-sender.factory'
import { LegacyEmailSender } from './legacy-email.sender'
import { SmtpEmailSender } from './smtp-email.sender'

describe('email sender factory', () => {
  it('usa los presets de Brevo, Resend y Gmail', () => {
    expect(resolveSmtpConfig({ MAIL_PROVIDER: 'brevo', SMTP_USER: 'a@b.co', SMTP_PASS: 'k' }))
      .toMatchObject({ host: 'smtp-relay.brevo.com', port: 587, secure: false, from: `${BRAND_NAME} <a@b.co>` })
    expect(resolveSmtpConfig({ MAIL_PROVIDER: 'resend', SMTP_PASS: 're_x', MAIL_FROM: 'Mi tienda <no-reply@tienda.co>' }))
      .toMatchObject({ host: 'smtp.resend.com', port: 465, secure: true, user: 'resend' })
    expect(resolveSmtpConfig({ MAIL_PROVIDER: 'gmail', SMTP_USER: 'yo@gmail.com', SMTP_PASS: 'app-pass' }))
      .toMatchObject({ host: 'smtp.gmail.com', secure: true })
  })

  it('sin credenciales o con legacy usa el transporte heredado', () => {
    expect(createEmailSender({})).toBeInstanceOf(LegacyEmailSender)
    expect(createEmailSender({ MAIL_PROVIDER: 'legacy', SMTP_HOST: 'x', SMTP_USER: 'u@x.co', SMTP_PASS: 'p' })).toBeInstanceOf(LegacyEmailSender)
    expect(createEmailSender({ SMTP_HOST: 'mail.x.co', SMTP_USER: 'u@x.co', SMTP_PASS: 'p' })).toBeInstanceOf(SmtpEmailSender)
  })

  it('no expone el contenido del correo en los errores', async () => {
    const sender = new SmtpEmailSender(
      { host: 'h', port: 1, secure: false, user: 'u', pass: 'p', from: 'f' },
      () => ({ sendMail: async () => { throw new Error('fallo con http://secreto/reset-password/TOKEN') } })
    )

    await expect(sender.send({ to: 'a@b.co', subject: 's', html: 'TOKEN' })).rejects.toThrow(/^No fue posible enviar el correo \(Error\)\.$/)
  })
})
