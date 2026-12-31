/** @jest-environment node */
import express from 'express'
import type { AddressInfo } from 'net'

import { createPushNotificationsRouter } from './push-notifications.routes'

describe('push notifications routes', () => {
  it('parsea el JSON de POST /subscription2 aunque la app no tenga body parser global', async () => {
    process.env.ALLOW_UNAUTHENTICATED_DEMO = 'true'
    let received: unknown
    const controller = {
      health: jest.fn(),
      subscribe: (req: express.Request, res: express.Response) => {
        received = req.body
        res.status(201).json({ id: 'sub-1' })
      },
      notify: jest.fn(),
      testNotification: jest.fn()
    }
    const app = express()

    app.use(createPushNotificationsRouter(controller as never))
    const server = app.listen(0)

    try {
      const { port } = server.address() as AddressInfo
      const payload = { endpoint: 'https://fcm.googleapis.com/x', expirationTime: null, keys: { p256dh: 'a', auth: 'b' } }
      const response = await fetch(`http://127.0.0.1:${port}/subscription2`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })

      expect(response.status).toBe(201)
      expect(received).toEqual(payload)
    } finally {
      server.close()
    }
  })
})
