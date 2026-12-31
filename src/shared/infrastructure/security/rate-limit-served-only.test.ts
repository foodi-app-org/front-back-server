import type { Request, Response } from 'express'

import { RateLimiter, rateLimitServedOnly } from './rate-limiter'

const run = async (middleware: ReturnType<typeof rateLimitServedOnly>, status: number): Promise<number> => {
  let finish: () => void = () => undefined
  let code = 0
  const res = {
    statusCode: status,
    setHeader: () => undefined,
    status (value: number) { code = value

 return this },
    json: () => undefined,
    once: (_: string, cb: () => void) => { finish = cb }
  } as unknown as Response
  let passed = false

  await middleware({} as Request, res, () => { passed = true })
  if (passed) { finish(); await new Promise(resolve => setTimeout(resolve, 5)) }

  return passed ? 200 : code
}

describe('rateLimitServedOnly', () => {
  const rules = [{ name: 'x', limit: 2, windowMs: 120_000, key: () => 'k' }]

  it('no cuenta respuestas 5xx', async () => {
    const mw = rateLimitServedOnly(rules, new RateLimiter())

    for (let i = 0; i < 5; i++) expect(await run(mw, 503)).toBe(200)
  })

  it('bloquea con 429 cuando respuestas atendidas superan el límite', async () => {
    const mw = rateLimitServedOnly(rules, new RateLimiter())

    expect(await run(mw, 201)).toBe(200)
    expect(await run(mw, 201)).toBe(200)
    expect(await run(mw, 201)).toBe(429)
  })
})
