const { OAuth2Client } = require('google-auth-library')
const nodemailer = require('nodemailer')

const sendEmail = async ({
  html = '<html></html>',
  from = process.env.EMAIL_TRANSPORT_ACCESS,
  to,
  subject = '',
  attachments
}) => {
  if (!to || !html || typeof html !== 'string' || !subject || typeof subject !== 'string') return

  const { CLIENT_ID, CLIENT_SECRET, REDIRECT_URL, REFRESH_TOKEN, EMAIL_TRANSPORT_ACCESS } = process.env
  const authClient = new OAuth2Client(CLIENT_ID, CLIENT_SECRET, REDIRECT_URL)
  authClient.setCredentials({ refresh_token: REFRESH_TOKEN })

  try {
    const accessToken = await authClient.getAccessToken()
    const transport = nodemailer.createTransport({
      service: 'gmail',
      secure: false,
      port: 25,
      auth: {
        type: 'OAuth2',
        user: EMAIL_TRANSPORT_ACCESS,
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        refreshToken: REFRESH_TOKEN,
        accessToken: accessToken.token
      }
    })
    return await transport.sendMail({ from, to, text: subject, subject, html, ...(attachments ? { attachments } : {}) })
  } catch {
    // Legacy callers check the result to detect an unavailable transport.
    return undefined
  }
}

module.exports = { sendEmail }
