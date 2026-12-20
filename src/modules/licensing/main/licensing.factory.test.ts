/** @jest-environment node */
import { buildLicensingPorts } from './licensing.factory'

/** A bad licensing config is logged and disables licensing: it never takes the backend down at import. */
describe('buildLicensingPorts', () => {
  const jwks = JSON.stringify({ keys: [{ kty: 'OKP', crv: 'Ed25519', x: 'AA', kid: 'k1' }] })
  const base = { POS_BILLING_URL: 'https://billing.test/api/v1/billing', POS_LICENSING_MODE: 'ENFORCE', POS_BILLING_ISSUER: 'https://billing.test' }
  let error: jest.SpyInstance

  beforeEach(() => { error = jest.spyOn(console, 'error').mockImplementation(() => undefined) })
  afterEach(() => error.mockRestore())

  it('without POS_BILLING_URL licensing is off', () => {
    expect(buildLicensingPorts({ POS_LICENSING_MODE: 'ENFORCE' })).toBeNull()
    expect(error).not.toHaveBeenCalled()
  })

  it.each([
    ['missing JWKS', { ...base }, /POS_BILLING_JWKS es obligatorio/],
    ['missing issuer', { ...base, POS_BILLING_JWKS: jwks, POS_BILLING_ISSUER: undefined }, /POS_BILLING_ISSUER es obligatorio/],
    ['invalid JWKS', { ...base, POS_BILLING_JWKS: '{"keys":1}' }, /POS_BILLING_JWKS no es válido/],
    ['unreadable JWKS', { ...base, POS_BILLING_JWKS: '{not json' }, /POS_BILLING_JWKS no es válido/]
  ])('%s → null and a clear error, without throwing', (_label, env, message) => {
    expect(buildLicensingPorts(env as NodeJS.ProcessEnv)).toBeNull()
    expect(error).toHaveBeenCalledWith(expect.stringMatching(message))
  })

  it('a complete config builds the ports', () => {
    expect(buildLicensingPorts({ ...base, POS_BILLING_JWKS: jwks } as NodeJS.ProcessEnv)?.config).toMatchObject({ issuer: base.POS_BILLING_ISSUER, mode: 'ENFORCE' })
  })
})
