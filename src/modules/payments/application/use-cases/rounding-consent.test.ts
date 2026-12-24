import { roundingConsent } from './register-sale-payment'

describe('roundingConsent: sentido del redondeo consentido en el pago', () => {
  it('sin consentimiento no hay redondeo', () => {
    expect(roundingConsent({})).toBeNull()
    expect(roundingConsent({ cashRoundDown: false, cashRounding: null })).toBeNull()
  })

  it('cashRounding indica el sentido; cashRoundDown es el contrato anterior (DOWN)', () => {
    expect(roundingConsent({ cashRounding: 'UP' })).toBe('UP')
    expect(roundingConsent({ cashRounding: 'DOWN' })).toBe('DOWN')
    expect(roundingConsent({ cashRoundDown: true })).toBe('DOWN')
    expect(roundingConsent({ cashRoundDown: true, cashRounding: 'DOWN' })).toBe('DOWN')
  })

  it('rechaza un sentido desconocido o dos sentidos a la vez', () => {
    expect(() => roundingConsent({ cashRounding: 'NEAREST' })).toThrow('inválido')
    expect(() => roundingConsent({ cashRounding: 'up' })).toThrow('inválido')
    expect(() => roundingConsent({ cashRounding: 'UP', cashRoundDown: true })).toThrow('dos sentidos')
  })
})
