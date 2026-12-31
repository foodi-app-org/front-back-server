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

import { resolveMembership } from '../../../../../shared/infrastructure/authorization/access-resolver'
import { AccountLinkError } from '../../../application/use-cases/account-link.use-case'
import { AuthCollaborators, AuthServices } from '../../../infrastructure/services'
import { identityBroker } from '../../../infrastructure/services/identity-broker.service'
import { identityProofs } from '../../../infrastructure/services/identity-proof.service'
import { AuthController } from '../controllers/auth.controller'
import { REFRESH_COOKIE_NAME } from '../cookies/refresh-token.cookie'

/** ACCOUNT_CONFIRM: la prueba solo la recibe la cuenta de la sesión y solo sirve para lo que se pidió al empezar. */
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const confirmation = { action: 'APPROVE_CORRECTION', resource: 'c-1:h1' }
const pending = { purpose: 'ACCOUNT_CONFIRM', actorUserId: 'user-1', sessionFamilyId: 'fam-1', installationId: 'inst-1', oidcNonce: 'nonce-1', storeId: 'store-1', expectedEmail: null, confirmation }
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

describe('identity broker · ACCOUNT_CONFIRM', () => {
  const controller = new AuthController()
  const env = { ...process.env }
  const prove = jest.spyOn(AuthServices.accountLinks, 'proveAccount')
  const accepts = jest.spyOn(AuthServices.accountSecurity, 'acceptsGoogle')
  const start = async (body: Record<string, unknown>) => {
    const res = response()

    await controller.identityStart(request({ purpose: 'ACCOUNT_CONFIRM', ...body }) as never, res as never)

    return res
  }
  const complete = async () => {
    const res = response()

    await controller.identityComplete(request({ transactionId: 'tx-1', assertion }) as never, res as never)

    return res
  }

  beforeAll(() => {
    process.env.AUTH_BROKER_ENABLED = 'true'
    process.env.AUTH_BROKER_URL = 'https://broker.test'
    process.env.AUTH_BROKER_SIGNING_PUBLIC_KEY = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    jest.spyOn(AuthCollaborators.tokenService, 'verify').mockReturnValue({ sub: 'user-1' } as never)
    jest.spyOn(AuthCollaborators.tokenService, 'verifyRefresh').mockReturnValue({ sub: 'user-1', familyId: 'fam-1' } as never)
    jest.spyOn(AuthCollaborators.audit, 'record').mockResolvedValue(undefined as never)
    jest.spyOn(AuthCollaborators.accountRepository, 'findById').mockResolvedValue({ id: 'user-1', name: '', email: 'dueno@test.co', password: null })
  })
  afterAll(() => { process.env = env; jest.restoreAllMocks() })
  beforeEach(() => {
    jest.mocked(identityBroker.start).mockClear()
    jest.mocked(identityBroker.getPending).mockReturnValue(pending as never)
    jest.mocked(identityBroker.consume).mockClear().mockReturnValue(pending as never)
    prove.mockReset().mockResolvedValue(undefined)
    accepts.mockReset().mockResolvedValue(true)
  })

  it('autorizar una corrección: solo el propietario del comercio llega a Google', async () => {
    member(false)
    expect((await start({ ...confirmation, idStore: 'store-1' })).code).toBe(403)
    member(true)
    expect((await start(confirmation)).code).toBe(403)
    expect(identityBroker.start).not.toHaveBeenCalled()
    expect((await start({ ...confirmation, idStore: 'store-1' })).code).toBe(201)
    expect(identityBroker.start).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: 'user-1', storeId: 'store-1', confirmation }))
  })

  it('la contraseña no lleva recurso ni comercio, y rechaza acciones o recursos inválidos', async () => {
    expect((await start({ action: 'PASSWORD', resource: 'algo', idStore: 'store-1' })).code).toBe(201)
    expect(identityBroker.start).toHaveBeenLastCalledWith(expect.objectContaining({ storeId: null, confirmation: { action: 'PASSWORD', resource: '' } }))
    for (const body of [{ action: 'OTRA', resource: 'x' }, { action: 'RECOVERY_PHONE', resource: '573001112222' }, { action: 'APPROVE_CORRECTION', idStore: 'store-1' }]) expect((await start(body)).code).toBe(400)
  })

  it('entrega una prueba que solo sirve para lo que se fijó al empezar', async () => {
    const res = await complete()
    const { proof } = (res.body as { data: { proof: string } }).data

    expect(res.code).toBe(200)
    expect(prove).toHaveBeenCalledWith(expect.objectContaining({ id: 'user-1' }), { identity: expect.objectContaining({ subject: 'google-sub' }) })
    expect(identityProofs.consume(proof, { userId: 'user-1', storeId: 'store-1', action: 'APPROVE_CORRECTION', resource: 'c-1:h1' })).toBe(true)
  })

  it('si la cuenta ya tiene contraseña, ni abre Google ni entrega prueba aunque se haya creado a mitad de camino', async () => {
    member(true)
    accepts.mockResolvedValue(false)
    const results = [await start({ ...confirmation, idStore: 'store-1' }), await complete()]

    for (const res of results) expect(res).toMatchObject({ code: 403, body: { code: 'PASSWORD_REQUIRED' } })
    expect(identityBroker.start).not.toHaveBeenCalled()
    expect(prove).not.toHaveBeenCalled()
  })

  it('con el Google de otra cuenta no entrega prueba', async () => {
    prove.mockRejectedValue(new AccountLinkError('INVALID_CREDENTIALS', 'Inicia sesión con Google usando dueno@test.co.', 401))
    const res = await complete()

    expect(res.code).toBe(401)
    expect(res.body).not.toHaveProperty('data')
  })

  it.each([['otra persona', { actorUserId: 'user-2' }], ['otra sesión', { sessionFamilyId: 'fam-2' }]])('si termina %s, no confirma', async (_name, change) => {
    jest.mocked(identityBroker.getPending).mockReturnValue({ ...pending, ...change } as never)
    expect((await complete()).code).toBe(403)
    expect(identityBroker.consume).not.toHaveBeenCalled()
  })
})
