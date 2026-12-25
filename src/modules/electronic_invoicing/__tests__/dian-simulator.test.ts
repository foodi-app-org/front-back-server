/** @jest-environment node */
import {
 developmentGateway, simulatedOutcome, simulatorActive
} from '../infrastructure/development/dian-simulator'

describe('simulador de la DIAN', () => {
  const saved = process.env.POS_FISCAL_SIMULATOR

  afterEach(() => { if (saved === undefined) delete process.env.POS_FISCAL_SIMULATOR; else process.env.POS_FISCAL_SIMULATOR = saved })

  it('solo responde desde la fuente, pedido de forma explícita y en habilitación', () => {
    expect(simulatedOutcome('TEST', '/x/dian-simulator.ts', 'accept')).toBe('accept')
    expect(simulatedOutcome('PRODUCTION', '/x/dian-simulator.ts', 'accept')).toBeNull()
    expect(simulatedOutcome('TEST', '/app/build/dian-simulator.js', 'accept')).toBeNull()
    for (const value of [undefined, '', 'true', 'ACCEPT']) expect(simulatedOutcome('TEST', '/x/dian-simulator.ts', value)).toBeNull()
  })

  it('en producción nunca entrega un transporte, aunque se pida', async () => {
    process.env.POS_FISCAL_SIMULATOR = 'accept'
    expect(developmentGateway('PRODUCTION')).toBeNull()
    expect(simulatorActive('PRODUCTION')).toBe(false)
    const reply = await developmentGateway('TEST')!.send('f', '<x/>')

    expect(reply.outcome.kind).toBe('ACCEPTED')
    expect(reply.messages.join()).toContain('no proviene de la DIAN')
    delete process.env.POS_FISCAL_SIMULATOR
    expect(developmentGateway('TEST')).toBeNull()
  })
})
