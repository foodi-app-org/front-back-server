import { posEnv } from './pos-env'

describe('posEnv', () => {
  it('lee la variable con el prefijo neutro', () => {
    expect(posEnv('CASH_VALIDATE_STORES', { POS_CASH_VALIDATE_STORES: 'true' })).toBe('true')
  })

  it('respeta la misma variable con un prefijo anterior', () => {
    expect(posEnv('CASH_VALIDATE_STORES', { ANTERIOR_CASH_VALIDATE_STORES: 'true' })).toBe('true')
  })

  it('prefiere el prefijo neutro y no confunde nombres parecidos', () => {
    expect(posEnv('CASH_STORES', { ANTERIOR_CASH_STORES: '[]', POS_CASH_STORES: '["a"]' })).toBe('["a"]')
    expect(posEnv('CASH_STORES', { X_OTHER_CASH_STORES: '["b"]' })).toBeUndefined()
  })
})
