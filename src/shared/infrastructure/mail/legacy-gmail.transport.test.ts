import { OAuth2Client } from 'google-auth-library'
import nodemailer from 'nodemailer'

import { sendEmail } from './legacy-gmail.transport'

const message = { to: 'cliente@example.com', subject: 'Código', html: '<p>1</p>' }

describe('legacy-gmail.transport', () => {
  const env = process.env
  const sendMail = jest.fn()

  beforeEach(() => {
    process.env = {
      ...env, CLIENT_ID: 'id', CLIENT_SECRET: 'test-secret', REFRESH_TOKEN: 'test-refresh', EMAIL_TRANSPORT_ACCESS: 'pos@example.com'
    }
    sendMail.mockReset().mockResolvedValue({ messageId: 'm1' })
    jest.spyOn(nodemailer, 'createTransport').mockReturnValue({ sendMail } as never)
  })
  afterEach(() => {
    process.env = env
    jest.restoreAllMocks()
  })

  it('envía con el token de acceso obtenido del refresh token', async () => {
    const getAccessToken = jest.spyOn(OAuth2Client.prototype, 'getAccessToken')
      .mockImplementation(async function (this: OAuth2Client) {
        expect(this.credentials.refresh_token).toBe('test-refresh')

        return { token: 'test-access' }
      } as never)

    await expect(sendEmail(message)).resolves.toEqual({ messageId: 'm1' })
    expect(getAccessToken).toHaveBeenCalledTimes(1)
    expect(nodemailer.createTransport).toHaveBeenCalledWith(expect.objectContaining({
      auth: expect.objectContaining({ type: 'OAuth2', clientId: 'id', accessToken: 'test-access' })
    }))
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: message.to, html: message.html }))
  })

  it('devuelve undefined si Google rechaza la autorización', async () => {
    jest.spyOn(OAuth2Client.prototype, 'getAccessToken').mockRejectedValue(new Error('invalid_grant') as never)

    await expect(sendEmail(message)).resolves.toBeUndefined()
    expect(sendMail).not.toHaveBeenCalled()
  })
})
