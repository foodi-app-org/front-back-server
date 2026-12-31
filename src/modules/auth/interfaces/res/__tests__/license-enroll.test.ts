/** @jest-environment node */
import { generateKeyPairSync } from 'crypto'
import jwt from 'jsonwebtoken'

jest.mock('../../../infrastructure/services/identity-broker.service', () => ({
  ...jest.requireActual('../../../infrastructure/services/identity-broker.service'),
  identityBroker: { start: jest.fn(async () => ({ transactionId: 'tx-1' })), getPending: jest.fn(), consume: jest.fn() }
}))
jest.mock('../../../../../shared/infrastructure/authorization/access-resolver', () => ({
  ...jest.requireActual('../../../../../shared/infrastructure/authorization/access-resolver'),
  resolveMembership: jest.fn()
}))
jest.mock('../../../infrastructure/services/auth-version.service', () => ({
  ...jest.requireActual('../../../infrastructure/services/auth-version.service'),
  currentAuthVersion: jest.fn(async () => 0),
  tokenAuthVersion: () => 0
}))
jest.mock('../../../../licensing/main/licensing.factory', () => ({
  LicensingServices: { license: { enabled: true, installationIdFor: () => 'inst-1', completeEnrollment: jest.fn(async () => ({ enrolled: true })) } }
}))

import { resolveMembership } from '../../../../../shared/infrastructure/authorization/access-resolver'
import { LicensingServices } from '../../../../licensing/main/licensing.factory'
import { AuthCollaborators } from '../../../infrastructure/services'
import { identityBroker } from '../../../infrastructure/services/identity-broker.service'
import { AuthController } from '../controllers/auth.controller'
import { REFRESH_COOKIE_NAME } from '../cookies/refresh-token.cookie'

/** LICENSE_ENROLL (free trial / plan activation): only the store owner, on start and on complete. */
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pending = { purpose: 'LICENSE_ENROLL', actorUserId: 'user-1', sessionFamilyId: 'fam-1', installationId: 'inst-1', oidcNonce: 'nonce-1', storeId: 'store-1', expectedEmail: null }
const assertion = jwt.sign({ sub: 'google-sub', email: 'dueno@test.co', email_verified: true, transaction_id: 'tx-1', nonce: 'nonce-1' },
  keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { algorithm: 'RS256', issuer: 'https://broker.test', audience: 'inst-1' })
const response = () => {
  const res = { code: 0, body: null as unknown, status (code: number) { this.code = code

 return this }, json (body: unknown) { this.body = body

 return this } }

  return res
}
const request = (body: Record<string, unknown>) => ({
  body, headers: { authorization: 'Bearer access' }, cookies: { [REFRESH_COOKIE_NAME]: 'refresh' }, ip: '127.0.0.1', get: () => 'http://localhost:3000'
})
const member = (isOwner: boolean) => jest.mocked(resolveMembership).mockResolvedValue({ idStore: 'store-1', userId: 'user-1', isOwner, eId: 'e1', role: null, permissions: {} } as never)

describe('identity broker · LICENSE_ENROLL', () => {
  const controller = new AuthController()
  const env = { ...process.env }

  beforeAll(() => {
    process.env.AUTH_BROKER_ENABLED = 'true'
    process.env.AUTH_BROKER_URL = 'https://broker.test'
    process.env.AUTH_BROKER_SIGNING_PUBLIC_KEY = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    jest.spyOn(AuthCollaborators.tokenService, 'verify').mockReturnValue({ sub: 'user-1' } as never)
    jest.spyOn(AuthCollaborators.tokenService, 'verifyRefresh').mockReturnValue({ sub: 'user-1', familyId: 'fam-1' } as never)
    jest.spyOn(AuthCollaborators.audit, 'record').mockResolvedValue(undefined as never)
  })
  afterAll(() => { process.env = env; jest.restoreAllMocks() })
  beforeEach(() => {
    jest.mocked(identityBroker.start).mockClear()
    jest.mocked(identityBroker.getPending).mockReturnValue(pending as never)
    jest.mocked(identityBroker.consume).mockReturnValue(pending as never)
    jest.mocked(LicensingServices.license.completeEnrollment).mockClear()
  })

  it('start: a member who is not the owner → 403, without going to Google', async () => {
    member(false)
    const res = response()

    await controller.identityStart(request({ purpose: 'LICENSE_ENROLL', idStore: 'store-1' }) as never, res as never)
    expect(res.code).toBe(403)
    expect(identityBroker.start).not.toHaveBeenCalled()
    member(true)
    const owner = response()

    await controller.identityStart(request({ purpose: 'LICENSE_ENROLL', idStore: 'store-1' }) as never, owner as never)
    expect(owner.code).toBe(201)
    expect(identityBroker.start).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'LICENSE_ENROLL', storeId: 'store-1', installationId: 'inst-1' }))
  })

  it('complete: ownership is checked again (revoked meanwhile) → 403, without enrolling', async () => {
    member(false)
    const res = response()

    await controller.identityComplete(request({ transactionId: 'tx-1', assertion }) as never, res as never)
    expect(res.code).toBe(403)
    expect(LicensingServices.license.completeEnrollment).not.toHaveBeenCalled()
    member(true)
    const owner = response()

    await controller.identityComplete(request({ transactionId: 'tx-1', assertion }) as never, owner as never)
    expect(owner.code).toBe(200)
    expect(LicensingServices.license.completeEnrollment).toHaveBeenCalledWith('store-1', assertion)
  })
})
