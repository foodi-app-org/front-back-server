/** @jest-environment node */
import { rateLimit,RateLimiter } from '../../../../../shared/infrastructure/security/rate-limiter'
import { createIdentityBrokerStartRules } from './identity-broker-rate-limits'

const request = (deviceId: string, ip = '192.168.1.10') => ({ body: { deviceId }, ip, socket: { remoteAddress: ip } })
const response = () => {
  const res = { code: 200, body: null as unknown, headers: {} as Record<string, string>, locals: {} as Record<string, unknown>,
    setHeader (key: string, value: string) { this.headers[key] = value },
    status (code: number) { this.code = code

 return this },
    json (body: unknown) { this.body = body

 return this } }

  return res
}

describe('identity broker start rate limits', () => {
  it('isola el límite por dispositivo y conserva un backstop por IP compartida', async () => {
    const middleware = rateLimit(createIdentityBrokerStartRules({ deviceLimit: 2, ipLimit: 3 }), new RateLimiter())
    const next = jest.fn()
    const invoke = async (id: string) => {
      const res = response()

      await middleware(request(id) as never, res as never, next)

      return res
    }

    expect((await invoke('device_alpha_1234567890')).code).toBe(200)
    expect((await invoke('device_alpha_1234567890')).code).toBe(200)
    expect((await invoke('device_alpha_1234567890')).body).toMatchObject({ limit: 'identity-broker-start:device' })
    expect((await invoke('device_bravo_1234567890')).code).toBe(200)
    expect((await invoke('device_charlie_1234567890')).body).toMatchObject({ limit: 'identity-broker-start:ip' })
    expect(next).toHaveBeenCalledTimes(3)
  })
})
