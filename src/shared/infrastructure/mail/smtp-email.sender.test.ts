/** @jest-environment node */
import {
 createServer, type Server, type Socket
} from 'node:net'

import { EmailNotSentError } from './email-sender.port'
import { SmtpEmailSender } from './smtp-email.sender'

/** Real nodemailer against a local server: which failures certainly happened before the message left. */
describe('SMTP failures', () => {
  let server: Server | null = null
  const sockets = new Set<Socket>()
  const listen = async (reply: (line: string, socket: Socket) => string | null): Promise<number> => {
    server = createServer(socket => {
      sockets.add(socket)
      socket.on('error', () => undefined)
      socket.on('data', data => { for (const line of data.toString().split('\r\n').filter(Boolean)) { const answer = reply(line, socket)

 if (answer) socket.write(`${answer}\r\n`) } })
      socket.write('220 test\r\n')
    })
    await new Promise<void>(resolve => { server!.listen(0, '127.0.0.1', resolve) })

    return (server.address() as { port: number }).port
  }
  const send = async (port: number, host = '127.0.0.1'): Promise<Error> =>
    await new SmtpEmailSender({ host, port, secure: false, user: 'user', pass: 'top-secret', from: 'a@test.local' })
      .send({ to: 'b@test.local', subject: 's', html: 'BODY' }).then(() => { throw new Error('sent') }, (error: Error) => error)
  const session = (line: string): string | null =>
    /^EHLO/i.test(line) ? '250 AUTH PLAIN' : /^AUTH/i.test(line) ? '235 ok' : /^(MAIL|RCPT)/i.test(line) ? '250 ok' : /^DATA/i.test(line) ? '354 go' : null

  afterEach(async () => {
    for (const socket of sockets) socket.destroy()
    sockets.clear()
    await new Promise<void>(resolve => { if (server) server.close(() => { resolve() }); else resolve() })
    server = null
  })

  it('connection refused: not sent', async () => {
    const port = await listen(() => null)

    await new Promise<void>(resolve => { server!.close(() => { resolve() }) })
    server = null
    const error = await send(port)

    expect(error).toBeInstanceOf(EmailNotSentError)
    expect(error.message).not.toContain('127.0.0.1')
  })

  it('unknown host: not sent', async () => { expect(await send(25, 'host.invalid')).toBeInstanceOf(EmailNotSentError) })

  it('login rejected: not sent, without leaking the server text or the password', async () => {
    const error = await send(await listen(line => /^AUTH/i.test(line) ? '535 rejected top-secret' : session(line)))

    expect(error).toBeInstanceOf(EmailNotSentError)
    expect(error.message).toBe('No fue posible enviar el correo (EAUTH).')
  })

  it('connection lost after DATA: unknown result, never reported as not sent', async () => {
    const error = await send(await listen((line, socket) => { if (line === '.') { socket.destroy()

 return null }

 return session(line) }))

    expect(error.message).not.toBe('sent')
    expect(error).not.toBeInstanceOf(EmailNotSentError)
  })
})
