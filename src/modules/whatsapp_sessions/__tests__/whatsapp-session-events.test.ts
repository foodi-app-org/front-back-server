/**
 * @jest-environment node
 */
import { EventEmitter } from 'node:events'
import type { AddressInfo } from 'node:net'
import { PubSub } from 'graphql-subscriptions'
import { type WebSocket,WebSocketServer } from 'ws'

import {
  forgetWhatsappSessionsForTests,
  rememberWhatsappSession,
  toIncomingMessage,
  toSessionChange,
  WhatsappEventRelay,
  type WhatsappSessionChangeEnvelope,
  whatsappSessionTopic
} from '../infrastructure/realtime/whatsapp-session-events'
import { canReceive } from '../interfaces/graphql/subscriptions/whatsapp-session-changed.subscription'

const event = (seq: number, sessionId = 'vt_store', type = 'session.status.changed') => ({
  v: 1, type, seq, sessionId, generation: 2, at: '2026-12-04T00:00:00.000Z',
  snapshot: { phase: 'ready', status: 'ready', qrGeneration: 3 }
})
const until = async (check: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms

  while (!check()) {
    if (Date.now() > end) throw new Error('timeout')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

describe('Eventos de sesiones de WhatsApp', () => {
  beforeEach(() => {
    forgetWhatsappSessionsForTests()
    rememberWhatsappSession('vt_store', { idStore: 'store-a', sessionId: 'row-1', scope: 'STORE', ownerUserId: null })
    rememberWhatsappSession('vt_user', { idStore: 'store-a', sessionId: 'row-2', scope: 'USER', ownerUserId: 'user-1' })
  })

  it('solo enruta eventos de sesiones conocidas y nunca incluye QR ni teléfono', () => {
    expect(toSessionChange({ ...event(1, 'vt_unknown') })).toBeNull()
    const change = toSessionChange({ ...event(1), qr: 'SECRET', phone: '573' } as never)!

    expect(change).toMatchObject({ storeId: 'store-a', sessionId: 'row-1', eventType: 'STATUS_CHANGED', phase: 'ready', sequence: 1 })
    expect(JSON.stringify(change)).not.toMatch(/SECRET|573/)
  })

  it('actividad de mensajes se reenvía como invalidación sin contenido', () => {
    const change = toSessionChange({ ...event(3), type: 'session.message.activity', direction: 'incoming' } as never)!

    expect(change).toMatchObject({ eventType: 'MESSAGE_ACTIVITY', storeId: 'store-a' })
    expect(JSON.stringify(change)).not.toContain('incoming')
  })

  it('sesión personal solo para su dueño; sesión del comercio requiere whatsapp:read', () => {
    const personal = toSessionChange(event(1, 'vt_user'))!
    const store = toSessionChange(event(2))!

    expect(canReceive(personal, 'user-1', {})).toBe(true)
    expect(canReceive(personal, 'user-2', { whatsapp: ['read', 'update'] } as never)).toBe(false)
    expect(canReceive(store, 'user-2', { whatsapp: ['read'] } as never)).toBe(true)
    expect(canReceive(store, 'user-2', {})).toBe(false)
  })

  it('relay: publica en el tópico del comercio, descarta duplicados/desordenados y resincroniza al reconectar', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })

    await new Promise(resolve => wss.once('listening', resolve))
    const { port } = wss.address() as AddressInfo
    const headers: string[] = []
    const sockets: WebSocket[] = []

    wss.on('connection', (ws, req) => {
      headers.push(String(req.headers['x-api-key']))
      sockets.push(ws)
      ws.send(JSON.stringify({ v: 1, type: 'sessions.snapshot', sessions: [] }))
    })

    const pubsub = new PubSub()
    const received: WhatsappSessionChangeEnvelope[] = []

    await pubsub.subscribe(whatsappSessionTopic('store-a'), (change: WhatsappSessionChangeEnvelope) => { received.push(change) })
    const otherStore: unknown[] = []

    await pubsub.subscribe(whatsappSessionTopic('store-b'), (change: unknown) => { otherStore.push(change) })

    const relay = new WhatsappEventRelay(pubsub, { url: `http://127.0.0.1:${port}`, token: 'tok', minDelayMs: 20, maxDelayMs: 50 })

    relay.start()
    await until(() => sockets.length === 1)
    await until(() => received.some(c => c.eventType === 'READY'))

    sockets[0].send(JSON.stringify(event(5)))
    sockets[0].send(JSON.stringify(event(5)))
    sockets[0].send(JSON.stringify(event(4)))
    sockets[0].send(JSON.stringify(event(6, 'vt_store', 'session.qr.updated')))
    await until(() => received.filter(c => c.eventType !== 'READY').length === 2)
    expect(received.filter(c => c.eventType !== 'READY').map(c => c.sequence)).toEqual([5, 6])

    // Service restarted: every known store resyncs on the loss and again on reconnect.
    sockets[0].terminate()
    await until(() => sockets.length === 2)
    await until(() => received.filter(c => c.eventType === 'READY').length >= 3)
    expect(received.filter(c => c.eventType === 'READY')).toHaveLength(3)
    sockets[1].send(JSON.stringify(event(1)))
    await until(() => received.some(c => c.sequence === 1))

    expect(headers).toEqual(['tok', 'tok'])
    expect(otherStore).toHaveLength(0)
    relay.stop()
    await new Promise(resolve => wss.close(resolve))
  })
  it('relay: al perder el servicio tras conectar, cada comercio conocido resincroniza; los reintentos fallidos no publican', async () => {
    rememberWhatsappSession('vt_other', { idStore: 'store-b', sessionId: 'row-3', scope: 'STORE', ownerUserId: null })
    const pubsub = new PubSub()
    const ready: string[] = []

    for (const store of ['store-a', 'store-b']) {
      await pubsub.subscribe(whatsappSessionTopic(store), (change: WhatsappSessionChangeEnvelope) => {
        if (change.eventType === 'READY') ready.push(change.storeId)
      })
    }
    const sockets: EventEmitter[] = []
    const relay = new WhatsappEventRelay(pubsub, {
      url: 'http://svc.test',
      token: 'tok',
      minDelayMs: 5,
      maxDelayMs: 5,
      createSocket: () => {
        const socket = Object.assign(new EventEmitter(), { terminate: () => {} })

        sockets.push(socket)

        return socket as unknown as WebSocket
      }
    })

    relay.start()
    sockets[0].emit('open')
    sockets[0].emit('close')
    await until(() => sockets.length === 2)
    expect(ready.sort()).toEqual(['store-a', 'store-b'])

    // Failed reconnect attempts (never opened) publish nothing.
    sockets[1].emit('close')
    await until(() => sockets.length === 3)
    sockets[2].emit('close')
    await until(() => sockets.length === 4)
    expect(ready).toHaveLength(2)
    relay.stop()
  })

  it('relay: agrupa MESSAGE_ACTIVITY por sesión (1 inmediata + 1 al cerrar la ventana); los demás eventos no se retienen', () => {
    jest.useFakeTimers()
    try {
      const pubsub = new PubSub()
      const published: WhatsappSessionChangeEnvelope[] = []

      jest.spyOn(pubsub, 'publish').mockImplementation(async (_topic: string, change: WhatsappSessionChangeEnvelope) => { published.push(change) })
      const socket = Object.assign(new EventEmitter(), { terminate: () => {} })
      const relay = new WhatsappEventRelay(pubsub, { url: 'http://svc.test', token: 'tok', activityWindowMs: 3000, createSocket: () => socket as unknown as WebSocket })

      relay.start()
      const send = (seq: number, sessionId: string, type: string): void => { socket.emit('message', JSON.stringify(event(seq, sessionId, type))) }
      const seen = (): Array<[string, string | null, number | null]> => published.map(change => [change.eventType, change.sessionId, change.sequence])

      for (let seq = 1; seq <= 5; seq++) send(seq, 'vt_store', 'session.message.activity')
      send(6, 'vt_store', 'session.status.changed')
      send(7, 'vt_user', 'session.message.activity')
      expect(seen()).toEqual([['MESSAGE_ACTIVITY', 'row-1', 1], ['STATUS_CHANGED', 'row-1', 6], ['MESSAGE_ACTIVITY', 'row-2', 7]])

      jest.advanceTimersByTime(2999)
      expect(published).toHaveLength(3)
      jest.advanceTimersByTime(1)
      expect(seen()[3]).toEqual(['MESSAGE_ACTIVITY', 'row-1', 5])
      jest.advanceTimersByTime(6000)
      expect(published).toHaveLength(4)

      // A new burst after the windows closed publishes right away again.
      send(8, 'vt_store', 'session.message.activity')
      send(9, 'vt_store', 'session.message.activity')
      expect(published).toHaveLength(5)
      relay.stop()
      expect(jest.getTimerCount()).toBe(0)
      jest.advanceTimersByTime(10_000)
      expect(published).toHaveLength(5)
    } finally {
      jest.useRealTimers()
    }
  })

  describe('mensajes recibidos', () => {
    const message = { id: 'm1', phone: '573009998877', senderName: 'Ana', text: 'Hola, ¿cómo va mi pedido t-61449539?', media: null, receivedAt: '2026-12-05T10:00:00.000Z' }
    const received = (seq: number, sessionId = 'vt_store', payload: unknown = message) => ({ ...event(seq, sessionId, 'session.message.received'), message: payload })

    it('se reenvía con remitente, texto y código de venta normalizado', () => {
      expect(toSessionChange(received(1))).toMatchObject({
        eventType: 'MESSAGE_RECEIVED', storeId: 'store-a', sessionId: 'row-1',
        message: { id: 'm1', phone: '573009998877', senderName: 'Ana', text: message.text, media: null, receivedAt: message.receivedAt, saleCode: 'T-61449539' }
      })
      expect(toSessionChange(event(2))!.message).toBeNull()
    })

    it('un mensaje enviado se reenvía como MESSAGE_SENT con destinatario y nombre de contacto', () => {
      expect(toSessionChange({ ...event(1, 'vt_store', 'session.message.sent'), message })).toMatchObject({
        eventType: 'MESSAGE_SENT', storeId: 'store-a', message: { phone: '573009998877', senderName: 'Ana', text: message.text }
      })
    })

    it('un mensaje mal formado se descarta; los campos inválidos se anulan o recortan', () => {
      expect(toSessionChange(received(1, 'vt_store', { id: 'm1', text: '  ' }))).toBeNull()
      expect(toSessionChange(received(1, 'vt_store', null))).toBeNull()
      expect(toIncomingMessage({ id: 'm1', text: 'x'.repeat(1500), phone: '+57 300', senderName: 'A'.repeat(200), receivedAt: 'ayer' })).toMatchObject({
        text: 'x'.repeat(1000), phone: null, senderName: 'A'.repeat(80), saleCode: null
      })
    })

    it('código de venta: T- y 8 dígitos exactos, aislado', () => {
      const code = (text: string): string | null => toIncomingMessage({ id: 'm', text })!.saleCode

      expect(code('T-61449539')).toBe('T-61449539')
      expect(code('ticket:T-12345678.')).toBe('T-12345678')
      expect(code('T-123456789')).toBeNull()
      expect(code('T-1234567')).toBeNull()
      expect(code('AT-12345678')).toBeNull()
      expect(code('XT-12345678')).toBeNull()
    })

    it('el contenido solo llega a quien administra la sesión (whatsapp:update); la personal solo a su dueño', () => {
      const store = toSessionChange(received(1))!
      const personal = toSessionChange(received(2, 'vt_user'))!

      expect(canReceive(store, 'user-2', { whatsapp: ['read'] } as never)).toBe(false)
      expect(canReceive(store, 'user-2', { whatsapp: ['read', 'update'] } as never)).toBe(true)
      expect(canReceive(personal, 'user-1', {})).toBe(true)
      expect(canReceive(personal, 'user-2', { whatsapp: ['read', 'update'] } as never)).toBe(false)
    })

    it('relay: no se agrupan, pero una ráfaga se corta por sesión y minuto', () => {
      jest.useFakeTimers()
      try {
        const pubsub = new PubSub()
        const published: WhatsappSessionChangeEnvelope[] = []

        jest.spyOn(pubsub, 'publish').mockImplementation(async (_topic: string, change: WhatsappSessionChangeEnvelope) => { published.push(change) })
        const socket = Object.assign(new EventEmitter(), { terminate: () => {} })
        const relay = new WhatsappEventRelay(pubsub, { url: 'http://svc.test', token: 'tok', maxReceivedPerMinute: 3, createSocket: () => socket as unknown as WebSocket })

        relay.start()
        let seq = 0
        const send = (sessionId: string): void => { socket.emit('message', JSON.stringify(received(++seq, sessionId))) }

        for (let i = 0; i < 5; i++) send('vt_store')
        send('vt_user')
        expect(published.map(change => change.sessionId)).toEqual(['row-1', 'row-1', 'row-1', 'row-2'])
        expect(relay.receivedBudgetsForTests()).toBe(2)
        jest.advanceTimersByTime(60_000)
        send('vt_store')
        expect(published).toHaveLength(5)
        // The quiet session's expired budget is released, not kept forever.
        expect(relay.receivedBudgetsForTests()).toBe(1)
        relay.stop()
      } finally {
        jest.useRealTimers()
      }
    })
  })

  describe('relay: URL del servicio', () => {
    const env = { url: process.env.WHATSAPP_SERVICE_URL, nodeEnv: process.env.NODE_ENV }

    afterEach(() => {
      if (env.url === undefined) delete process.env.WHATSAPP_SERVICE_URL
      else process.env.WHATSAPP_SERVICE_URL = env.url
      process.env.NODE_ENV = env.nodeEnv
    })

    const capture = (): { urls: string[], relay: WhatsappEventRelay } => {
      const urls: string[] = []
      const relay = new WhatsappEventRelay(new PubSub(), {
        token: 'tok',
        createSocket: (url) => {
          urls.push(url)

          return Object.assign(new EventEmitter(), { terminate: () => {} }) as unknown as WebSocket
        }
      })

      return { urls, relay }
    }

    it('sin WHATSAPP_SERVICE_URL en desarrollo usa el mismo default que el gateway', () => {
      delete process.env.WHATSAPP_SERVICE_URL
      process.env.NODE_ENV = 'development'
      const { urls, relay } = capture()

      relay.start()
      relay.stop()
      expect(urls).toEqual(['ws://localhost:3001/api/v1/sessions/events'])
    })

    it('en producción sin WHATSAPP_SERVICE_URL no conecta', () => {
      delete process.env.WHATSAPP_SERVICE_URL
      process.env.NODE_ENV = 'production'
      const { urls, relay } = capture()

      relay.start()
      relay.stop()
      expect(urls).toEqual([])
    })
  })
})
