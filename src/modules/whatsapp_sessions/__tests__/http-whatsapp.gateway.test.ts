/**
 * @jest-environment node
 */
import {
 createServer, type IncomingMessage, type Server, type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'

import { HttpWhatsappGateway } from '../infrastructure/gateway/http-whatsapp.gateway'

type Handler = (req: IncomingMessage, res: ServerResponse) => void

const serve = async (handler: Handler): Promise<{ url: string, close: () => Promise<void>, hits: string[] }> => {
  const hits: string[] = []
  const server: Server = createServer((req, res) => { hits.push(`${req.method} ${req.url} ${req.headers['x-api-key']}`); handler(req, res) })

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo

  return {
    url: `http://127.0.0.1:${port}`,
    hits,
    close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
  }
}
/** `connection: close`: a reused keep-alive socket to a closed server fails as «reset» (uncertain), not as «unreachable». */
const json = (res: ServerResponse, status: number, body: unknown): void => {
  // Do not reuse a socket after the test server closes: that would produce an ambiguous reset.
  res.writeHead(status, { 'content-type': 'application/json', connection: 'close' }).end(JSON.stringify(body))
}

describe('HttpWhatsappGateway', () => {
  it('propaga la fase detallada y envía la clave interna', async () => {
    const svc = await serve((_req, res) => json(res, 200, { status: 'connecting', qr: null, phone: null, phase: 'reconnecting', linked: true, nextRetryAt: '2026-12-04T00:00:00.000Z' }))
    const state = await new HttpWhatsappGateway(svc.url, 'secret').status('vt_a')

    expect(state).toMatchObject({ status: 'connecting', phase: 'reconnecting', linked: true })
    expect(svc.hits[0]).toBe('GET /api/v1/sessions/vt_a secret')
    await svc.close()
  })

  it('servicio inalcanzable: el envío es un fallo seguro (no se envió)', async () => {
    const svc = await serve((_req, res) => json(res, 200, {}))
    const { url } = svc

    await svc.close()
    await expect(new HttpWhatsappGateway(url, 'k').send('vt_a', '573001112233', 'hola'))
      .resolves.toMatchObject({ ok: false, reason: 'SERVICE_UNAVAILABLE' })
  })

  it('resultado incierto del proveedor se informa como UNCONFIRMED', async () => {
    const svc = await serve((_req, res) => json(res, 504, { error: 'No se pudo confirmar el envío.', code: 'UNCONFIRMED' }))

    await expect(new HttpWhatsappGateway(svc.url, 'k').send('vt_a', '573001112233', 'hola'))
      .resolves.toEqual({ ok: false, reason: 'UNCONFIRMED', message: 'No se pudo confirmar el envío.' })
    await svc.close()
  })

  it('sin respuesta tras entregar la petición: UNCONFIRMED (nunca "no enviado")', async () => {
    process.env.WHATSAPP_SEND_TIMEOUT_MS = '150'
    jest.resetModules()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { HttpWhatsappGateway: Gateway } = require('../infrastructure/gateway/http-whatsapp.gateway') as typeof import('../infrastructure/gateway/http-whatsapp.gateway')
    const svc = await serve(() => { /* never answers */ })

    await expect(new Gateway(svc.url, 'k').send('vt_a', '573001112233', 'hola'))
      .resolves.toMatchObject({ ok: false, reason: 'UNCONFIRMED' })
    delete process.env.WHATSAPP_SEND_TIMEOUT_MS
    await svc.close()
  })

  it('cancelar vinculación: informa si se canceló o si el teléfono ya estaba vinculado', async () => {
    const done = await serve((_req, res) => json(res, 200, { cancelled: true, session: { status: 'disconnected', qr: null, phone: null, phase: 'stopped', linked: false } }))

    await expect(new HttpWhatsappGateway(done.url, 'k').cancelLink('vt_a')).resolves.toMatchObject({ ok: true, cancelled: true, state: { phase: 'stopped', linked: false } })
    expect(done.hits).toEqual(['POST /api/v1/sessions/vt_a/cancel k'])
    await done.close()

    const late = await serve((_req, res) => json(res, 200, { cancelled: false, session: { status: 'authenticated', qr: null, phone: null, phase: 'authenticated', linked: true } }))

    await expect(new HttpWhatsappGateway(late.url, 'k').cancelLink('vt_a')).resolves.toMatchObject({ ok: true, cancelled: false, state: { phase: 'authenticated' } })
    await late.close()
    await expect(new HttpWhatsappGateway('', 'k').cancelLink('vt_a')).resolves.toMatchObject({ ok: false, message: expect.stringMatching(/no responde/) })
  })

  it('cancelar vinculación con un servicio antiguo, con error o con respuesta rara: nunca afirma que se canceló', async () => {
    for (const [status, body, text] of [[404, {}, /versión/], [500, { error: 'x' }, /Inténtalo de nuevo/], [200, {}, /Inténtalo de nuevo/]] as const) {
      const svc = await serve((_req, res) => json(res, status, body))

      await expect(new HttpWhatsappGateway(svc.url, 'k').cancelLink('vt_a')).resolves.toMatchObject({ ok: false, message: expect.stringMatching(text) })
      await svc.close()
    }
  })

  it('logout: refleja la respuesta real del servicio', async () => {
    const ok = await serve((_req, res) => json(res, 200, { success: true, remote: 'skipped', localRemoved: true }))

    await expect(new HttpWhatsappGateway(ok.url, 'k').logout('vt_a')).resolves.toEqual({ ok: true, remote: 'skipped' })
    await ok.close()

    const failed = await serve((_req, res) => json(res, 500, { success: false, remote: 'failed', localRemoved: false }))
    const partial = await new HttpWhatsappGateway(failed.url, 'k').logout('vt_a')

    expect(partial).toMatchObject({ ok: false })
    // The service already stopped the session: never claim nothing changed.
    expect(partial.ok ? '' : partial.message).not.toMatch(/no se modificó/)
    expect(partial.ok ? '' : partial.message).toMatch(/Dispositivos vinculados/)
    await failed.close()

    await expect(new HttpWhatsappGateway('', 'k').logout('vt_a')).resolves.toMatchObject({ ok: false, message: expect.stringMatching(/no se modificó/) })

    const legacy = await serve((_req, res) => json(res, 200, { success: true }))

    await expect(new HttpWhatsappGateway(legacy.url, 'k').logout('vt_a')).resolves.toEqual({ ok: true, remote: 'confirmed' })
    await legacy.close()
  })

  it('start que excede el tiempo informa "connecting" (sigue en curso), no indisponible', async () => {
    process.env.WHATSAPP_START_TIMEOUT_MS = '150'
    jest.resetModules()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { HttpWhatsappGateway: Gateway } = require('../infrastructure/gateway/http-whatsapp.gateway') as typeof import('../infrastructure/gateway/http-whatsapp.gateway')
    const svc = await serve(() => { /* slow start */ })

    await expect(new Gateway(svc.url, 'k').start('vt_a')).resolves.toMatchObject({ status: 'connecting' })
    delete process.env.WHATSAPP_START_TIMEOUT_MS
    await svc.close()
  })

  it('logout rechazado antes de actuar (401/400/503): la vinculación no se modificó', async () => {
    for (const status of [401, 400, 503]) {
      const svc = await serve((_req, res) => json(res, status, { error: 'x' }))

      try {
        const result = await new HttpWhatsappGateway(svc.url, 'k').logout('vt_a')

        expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/no se modificó/) })
        expect(result).not.toMatchObject({ message: expect.stringMatching(/Dispositivos vinculados/) })
      } finally {
        await svc.close()
      }
    }
  })

  it('logout con error interno sin detalle: resultado no confirmado', async () => {
    const svc = await serve((_req, res) => json(res, 500, { error: 'boom' }))

    try {
      const result = await new HttpWhatsappGateway(svc.url, 'k').logout('vt_a')

      expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/no confirmó/) })
    } finally {
      await svc.close()
    }
  })

  it('logout sin respuesta a tiempo: resultado desconocido, no afirma que nada cambió', async () => {
    process.env.WHATSAPP_LOGOUT_TIMEOUT_MS = '150'
    jest.resetModules()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { HttpWhatsappGateway: Gateway } = require('../infrastructure/gateway/http-whatsapp.gateway') as typeof import('../infrastructure/gateway/http-whatsapp.gateway')
    const svc = await serve(() => { /* slow logout */ })
    const result = await new Gateway(svc.url, 'k').logout('vt_a')

    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/no confirmó/) })
    expect(result.ok ? '' : result.message).not.toMatch(/no se modificó/)
    delete process.env.WHATSAPP_LOGOUT_TIMEOUT_MS
    await svc.close()
  })

  it('campaña: aceptada devuelve el id; JSON con números y mensaje; contadores de mensajes en el estado', async () => {
    const bodies: string[] = []
    const svc = await serve((req, res) => {
      if (req.method === 'GET') { json(res, 200, { status: 'ready', qr: null, phone: '573', phase: 'ready', messages: { incoming: 2, outgoing: 5 } })

 return }
      let body = ''

      req.on('data', (chunk: Buffer) => { body += chunk.toString() })
      req.on('end', () => { bodies.push(body); json(res, 202, { success: true, campaignId: 7, totalContacts: 2, queued: 2 }) })
    })

    try {
      const gateway = new HttpWhatsappGateway(svc.url, 'k')

      await expect(gateway.sendCampaign('vt_a', ['3001', '3002'], 'hola')).resolves.toEqual({ ok: true, campaignId: 7, totalContacts: 2, queued: 2 })
      expect(svc.hits[0]).toBe('POST /api/v1/sessions/vt_a/campaign k')
      expect(JSON.parse(bodies[0] ?? '{}')).toEqual({ phones: ['3001', '3002'], message: 'hola' })
      await expect(gateway.status('vt_a')).resolves.toMatchObject({ messages: { incoming: 2, outgoing: 5 } })
    } finally {
      await svc.close()
    }
  })

  it('envío con imagen: la imagen viaja en el JSON; contenido rechazado es INVALID_INPUT, no INVALID_PHONE', async () => {
    const bodies: string[] = []
    let reply: [number, Record<string, unknown>] = [200, { success: true }]
    const svc = await serve((req, res) => {
      let body = ''

      req.on('data', (chunk: Buffer) => { body += chunk.toString() })
      req.on('end', () => { bodies.push(body); json(res, reply[0], reply[1]) })
    })

    try {
      const gateway = new HttpWhatsappGateway(svc.url, 'k')
      const image = { data: 'iVBORw0KGgo=', filename: 'promo.png' }

      await expect(gateway.send('vt_a', '3001', 'pie', image)).resolves.toEqual({ ok: true })
      expect(JSON.parse(bodies[0] ?? '{}')).toEqual({ phone: '3001', message: 'pie', image })
      await expect(gateway.sendCampaign('vt_a', ['3001'], 'pie', undefined, image)).resolves.toMatchObject({ ok: false })
      expect(JSON.parse(bodies[1] ?? '{}')).toEqual({ phones: ['3001'], message: 'pie', image })
      reply = [400, { code: 'INVALID_INPUT', error: 'Solo se admiten imágenes JPG, PNG o WebP.' }]
      await expect(gateway.send('vt_a', '3001', 'pie', image)).resolves.toEqual({ ok: false, reason: 'INVALID_INPUT', message: 'Solo se admiten imágenes JPG, PNG o WebP.' })
      reply = [400, { error: 'Número inválido' }]
      await expect(gateway.send('vt_a', 'x', 'pie')).resolves.toMatchObject({ ok: false, reason: 'INVALID_PHONE' })
    } finally {
      await svc.close()
    }
  })

  it('contactos: devuelve solo entradas válidas y clasifica fallos', async () => {
    let reply: [number, unknown] = [200, { contacts: [
      { phone: '573001112233', name: 'Ana', pushname: null, saved: true },
      { phone: 'x', name: null, pushname: null, saved: false },
      { phone: '573004445566', name: 3, pushname: null, saved: false }
    ] }]
    const svc = await serve((_req, res) => json(res, reply[0], reply[1]))

    try {
      const gateway = new HttpWhatsappGateway(svc.url, 'k')

      await expect(gateway.listContacts('vt_a')).resolves.toEqual({ ok: true, contacts: [{ phone: '573001112233', name: 'Ana', pushname: null, saved: true }] })
      expect(svc.hits[0]).toBe('GET /api/v1/sessions/vt_a/contacts k')
      reply = [409, { code: 'NOT_READY', error: 'No conectada.' }]
      await expect(gateway.listContacts('vt_a')).resolves.toMatchObject({ ok: false, reason: 'SESSION_NOT_READY' })
      reply = [502, { code: 'FAILED', error: 'Falló.' }]
      await expect(gateway.listContacts('vt_a')).resolves.toMatchObject({ ok: false, reason: 'UNKNOWN', message: 'Falló.' })
    } finally {
      await svc.close()
    }
  })

  it('campaña: clasifica rechazos sin afirmar que no se creó cuando el resultado es incierto', async () => {
    const cases: Array<[number, Record<string, unknown>, string]> = [
      [409, { code: 'CAMPAIGN_RUNNING', error: 'Ya hay una campaña en ejecución.' }, 'CAMPAIGN_RUNNING'],
      [409, { code: 'NOT_READY', error: 'WhatsApp no está conectado.' }, 'SESSION_NOT_READY'],
      [400, { code: 'INVALID_INPUT', error: 'x' }, 'INVALID_INPUT'],
      [503, {}, 'SERVICE_UNAVAILABLE'],
      [500, {}, 'UNCONFIRMED'],
      [202, {}, 'UNCONFIRMED']
    ]

    for (const [status, body, reason] of cases) {
      const svc = await serve((_req, res) => json(res, status, body))

      try {
        await expect(new HttpWhatsappGateway(svc.url, 'k').sendCampaign('vt_a', ['3001'], 'hola')).resolves.toMatchObject({ ok: false, reason })
      } finally {
        await svc.close()
      }
    }
  })
})
