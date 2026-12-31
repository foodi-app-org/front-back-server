import {
 generateKeyPairSync, type KeyObject,sign
} from 'crypto'

import {
 LicensingError, type LicensingMode,saleVerdict
} from '../domain/license'
import type { LicenseDecision } from '../domain/permit'
import {
 type BillingApi,BillingHttpError, CLOCK_SKEW_MESSAGE
} from '../infrastructure/billing-client'
import type { DeviceIdentity } from '../infrastructure/device-identity'
import {
 type LicenseRepository, type LicenseRow, type LicenseRowPatch,LicenseService
} from './license.service'

const ISSUER = 'https://billing.test'
const KID = 'k1'
const STORE = 'store-local-1'
const BILLING_STORE = '11111111-1111-4111-8111-111111111111'
const INSTALLATION = '22222222-2222-4222-8222-222222222222'
const PRICE = '33333333-3333-4333-8333-333333333333'
const ATTEMPT = '44444444-4444-4444-8444-444444444444'
const T0 = Date.parse('2027-03-01T14:00:00.000Z')
const DAY = 86_400_000
const b64 = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url')
const signer = generateKeyPairSync('ed25519')
const jwks = { keys: [{ ...signer.publicKey.export({ format: 'jwk' }), kid: KID }] as Array<Record<string, unknown>> }
const permit = (over: Record<string, unknown> = {}, key: KeyObject = signer.privateKey): string => {
  const iat = Math.floor(T0 / 1000)
  const claims = {
    typ: 'pos-entitlement', v: 1, iss: ISSUER, aud: 'pos', sub: BILLING_STORE, ins: INSTALLATION,
    seq: 1, iat, nbf: iat - 60, exp: iat + 7 * 86_400, mode: 'ENFORCE', allowed: true, status: 'TRIALING', reason: null,
    entitledUntil: new Date(T0 + 5 * DAY).toISOString(), trialEndsAt: new Date(T0 + 5 * DAY).toISOString(), coverageEndsAt: null,
    refreshAfter: new Date(T0 + 3_600_000).toISOString(), offlineUntil: new Date(T0 + 7 * DAY).toISOString(),
    openOrdersGraceSeconds: 7200, plan: { code: null, limits: {}, features: [] }, ...over
  }
  const input = `${b64({ alg: 'EdDSA', kid: KID })}.${b64(claims)}`

  return `${input}.${sign(null, Buffer.from(input), key).toString('base64url')}`
}
const assertion = b64({ alg: 'RS256' }) + '.' + b64({ aud: INSTALLATION, sub: 'google-sub', email: 'Dueno@Test.co' }) + '.sig'

class MemoryRepo implements LicenseRepository {
  rows = new Map<string, LicenseRow>()

  async find (idStore: string) { return this.rows.get(idStore) ?? null }

  async save (idStore: string, patch: LicenseRowPatch) {
    const base: LicenseRow = this.rows.get(idStore) ?? {
      idStore, installationId: null, billingStoreId: null, ownerEmail: null, permit: null, permitSeq: null, permitIat: null,
      maxTrustedTimeMs: 0, lastRefreshAt: null, lastError: null
    }
    const row = { ...base, ...patch }

    this.rows.set(idStore, row)

    return row
  }
}

const identity: DeviceIdentity = { installationId: INSTALLATION, publicKeyPem: 'pem', signJws: payload => `proof.${b64(payload)}.sig` }
const setup = (options: { mode?: LicensingMode, now?: number, billing?: Partial<BillingApi> } = {}) => {
  let now = options.now ?? T0
  const repo = new MemoryRepo()
  const billing = {
    jwks: jest.fn(async () => jwks),
    plans: jest.fn(async () => []),
    enroll: jest.fn(async () => ({ storeId: BILLING_STORE, ownerId: 'owner-1' })),
    activateTrial: jest.fn(async () => ({ permit: permit() })),
    entitlement: jest.fn(async () => ({ permit: permit() })),
    portalLink: jest.fn(async () => ({ code: 'link-code-0123456789' })),
    exchangePortalLink: jest.fn(async () => ({ token: 'owner-token', expiresAt: new Date(now + 300_000).toISOString(), storeId: BILLING_STORE, scope: 'PAY' })),
    owner: jest.fn(),
    ...options.billing
  } as unknown as jest.Mocked<BillingApi>
  const hasOpenWork = jest.fn(async (_idStore: string, _userId: string | null) => false)
  const hasOpenOrders = jest.fn(async (_idStore: string) => false)
  const service = new LicenseService({
    billing, repo, identityFor: () => identity, storeName: async () => 'Remo comidas', hasOpenWork, hasOpenOrders,
    config: { issuer: ISSUER, trustedJwks: jwks, allowRemoteJwks: false, mode: options.mode ?? 'ENFORCE' },
    now: () => new Date(now)
  })

  return { service, repo, billing, hasOpenWork, hasOpenOrders, advance: (ms: number) => { now += ms } }
}
const decision = (over: Partial<LicenseDecision>): LicenseDecision =>
  ({ state: 'ACTIVE', commercialAllowed: true, enforced: true, cutoffAt: null, refreshDue: false, ...over })

describe('saleVerdict', () => {
  const blocked = decision({ state: 'BLOCKED_TRIAL_EXPIRED', commercialAllowed: false })

  it('blocks only with local ENFORCE and billing ENFORCE', () => {
    expect(saleVerdict('ENFORCE', blocked)).toEqual({ allowed: false, wouldBlock: true, message: expect.stringContaining('prueba gratis terminó') })
    expect(saleVerdict('OBSERVE', blocked)).toMatchObject({ allowed: true, wouldBlock: true })
    expect(saleVerdict('ENFORCE', { ...blocked, enforced: false })).toMatchObject({ allowed: true, wouldBlock: true })
    expect(saleVerdict('OFF', blocked)).toEqual({ allowed: true, wouldBlock: false, message: null })
    expect(saleVerdict('ENFORCE', decision({}))).toEqual({ allowed: true, wouldBlock: false, message: null })
  })
})

describe('LicenseService', () => {
  it('never restricts when billing is not configured', async () => {
    const service = new LicenseService(null)

    await expect(service.assertSale(STORE)).resolves.toBeUndefined()
    expect((await service.status(STORE, { isOwner: true })).licensing).toBe('DISABLED')
  })

  it('blocks new sales of a store that never activated the trial', async () => {
    const { service } = setup()

    await expect(service.assertSale(STORE)).rejects.toMatchObject({ code: 'LICENSE_REQUIRED', message: expect.stringContaining('aún no tiene un plan') })
    const status = await service.status(STORE, { isOwner: true })

    expect(status).toMatchObject({ enrolled: false, state: 'BLOCKED_NO_LICENSE', salesBlocked: true })
  })

  it('a store without a plan may not create anything until the trial starts, and again once it ends', async () => {
    const { service, billing, advance } = setup()

    await expect(service.writeBlock(STORE, 'createClients')).resolves.toContain('aún no tiene un plan')
    await service.completeEnrollment(STORE, assertion)
    await expect(service.writeBlock(STORE, 'createClients')).resolves.toBeNull()
    billing.entitlement.mockRejectedValue(new Error('offline'))
    advance(5 * DAY)
    await expect(service.writeBlock(STORE, 'createClients')).resolves.toContain('prueba gratis terminó')
  })

  it('changes stay open in OBSERVE, without billing, on our own failure and while the license is only unverified', async () => {
    await expect(setup({ mode: 'OBSERVE' }).service.writeBlock(STORE, 'createClients')).resolves.toBeNull()
    await expect(new LicenseService(null).writeBlock(STORE, 'createClients')).resolves.toBeNull()

    const broken = setup()

    jest.spyOn(broken.repo, 'find').mockRejectedValue(new Error('SQLITE_BUSY'))
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)

    await expect(broken.service.writeBlock(STORE, 'createClients')).resolves.toBeNull()
    expect(log).toHaveBeenCalled()
    log.mockRestore()

    const paid = permit({ status: 'ACTIVE', entitledUntil: new Date(T0 + 30 * DAY).toISOString(), coverageEndsAt: new Date(T0 + 30 * DAY).toISOString() })
    const offline = setup({ billing: { activateTrial: jest.fn(async () => ({ permit: paid })), entitlement: jest.fn(async () => { throw new Error('offline') }) } as never })

    await offline.service.completeEnrollment(STORE, assertion)
    offline.advance(8 * DAY)
    expect((await offline.service.status(STORE, { isOwner: true })).state).toBe('LICENSE_UNVERIFIED')
    await expect(offline.service.writeBlock(STORE, 'createClients')).resolves.toBeNull()
    await expect(offline.service.assertSale(STORE)).rejects.toMatchObject({ code: 'LICENSE_REQUIRED' })
  })

  it('OBSERVE only counts what it would have blocked', async () => {
    const { service } = setup({ mode: 'OBSERVE' })

    await expect(service.assertSale(STORE)).resolves.toBeUndefined()
    expect(service.observedBlocks).toBe(1)
  })

  it('enrolls with a proof of possession, starts the 5-day trial and allows sales until it ends', async () => {
    const { service, billing, repo, advance } = setup()
    const status = await service.completeEnrollment(STORE, assertion)

    expect(billing.enroll).toHaveBeenCalledWith(identity, expect.objectContaining({
      assertion, store: { localStoreId: STORE, name: 'Remo comidas' }
    }))
    const proof = (billing.enroll.mock.calls[0][1] as { deviceProof: string }).deviceProof

    expect(JSON.parse(Buffer.from(proof.split('.')[1], 'base64url').toString())).toMatchObject({ iss: INSTALLATION, aud: 'billing-enroll', sub: 'google-sub' })
    expect(status).toMatchObject({ enrolled: true, state: 'TRIALING', salesBlocked: false, trialEndsAt: new Date(T0 + 5 * DAY).toISOString(), ownerEmail: 'dueno@test.co' })
    expect(repo.rows.get(STORE)).toMatchObject({ billingStoreId: BILLING_STORE, installationId: INSTALLATION, permitSeq: 1 })
    await expect(service.assertSale(STORE)).resolves.toBeUndefined()

    // Offline, on day 5 the cutoff applies with the data already on the device.
    billing.entitlement.mockRejectedValue(new Error('offline'))
    advance(5 * DAY)
    await expect(service.assertSale(STORE)).rejects.toMatchObject({ code: 'LICENSE_REQUIRED', message: expect.stringContaining('prueba gratis terminó') })
  })

  it('hides owner details from other members', async () => {
    const { service } = setup()

    await service.completeEnrollment(STORE, assertion)
    expect(await service.status(STORE, { isOwner: false })).toMatchObject({ ownerEmail: null, lastError: null, state: 'TRIALING' })
  })

  it('rejects an assertion addressed to another installation', async () => {
    const { service, billing } = setup()
    const other = b64({}) + '.' + b64({ aud: 'otra', sub: 'x' }) + '.s'

    await expect(service.completeEnrollment(STORE, other)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(billing.enroll).not.toHaveBeenCalled()
  })

  it('rejects permits signed by another key or for another store, and ignores older ones', async () => {
    const forged = generateKeyPairSync('ed25519').privateKey
    const { service, billing } = setup({ billing: { activateTrial: jest.fn(async () => ({ permit: permit({}, forged) })) } })

    billing.entitlement.mockRejectedValueOnce(new Error('offline'))
    await service.completeEnrollment(STORE, assertion)
    // Forged trial permit rejected: nothing accepted yet.
    expect((await service.status(STORE, { isOwner: true })).state).toBe('BLOCKED_NO_LICENSE')
    await service.refresh(STORE)
    expect((await service.status(STORE, { isOwner: true })).state).toBe('TRIALING')

    billing.entitlement.mockResolvedValueOnce({ permit: permit({ sub: '99999999-9999-4999-8999-999999999999' }) })
    await expect(service.refresh(STORE)).rejects.toMatchObject({ code: 'BILLING_UNAVAILABLE' })

    billing.entitlement.mockResolvedValueOnce({ permit: permit({ seq: 5, status: 'ACTIVE', coverageEndsAt: new Date(T0 + 30 * DAY).toISOString(), entitledUntil: new Date(T0 + 30 * DAY).toISOString() }) })
    await service.refresh(STORE)
    billing.entitlement.mockResolvedValueOnce({ permit: permit({ seq: 2, allowed: false, reason: 'UNPAID' }) })
    await service.refresh(STORE)
    expect((await service.status(STORE, { isOwner: true })).state).toBe('ACTIVE')
  })

  it('unlinks the store when billing revoked the installation', async () => {
    const { service, billing, repo } = setup()

    await service.completeEnrollment(STORE, assertion)
    billing.entitlement.mockRejectedValueOnce(new BillingHttpError(403, 'INSTALLATION_REVOKED', 'revoked'))
    await expect(service.refresh(STORE)).rejects.toMatchObject({ code: 'LICENSE_REQUIRED' })
    expect(repo.rows.get(STORE)).toMatchObject({ billingStoreId: null, permit: null })
    expect((await service.status(STORE, { isOwner: true })).state).toBe('BLOCKED_NO_LICENSE')
  })

  it('starts a checkout with the server amount and refuses unsafe payment URLs', async () => {
    const owner = jest.fn(async () => ({
      attemptId: ATTEMPT, amountCents: 2_990_000, currency: 'COP', status: 'CREATED', expiresAt: new Date(T0 + 3_600_000).toISOString(),
      price: { label: 'Mensual' }, checkout: { kind: 'REDIRECT', url: 'https://checkout.wompi.co/p/?ref=abc' }
    }))
    const { service, billing } = setup({ billing: { owner: owner as unknown as BillingApi['owner'] } })

    await expect(service.checkout(STORE, PRICE, 'idem-key-0001')).rejects.toMatchObject({ code: 'INVALID_STATE' })
    await service.completeEnrollment(STORE, assertion)
    const result = await service.checkout(STORE, PRICE, 'idem-key-0001')

    expect(result).toMatchObject({ attemptId: ATTEMPT, amountCents: 2_990_000, currency: 'COP', url: 'https://checkout.wompi.co/p/?ref=abc' })
    expect(owner).toHaveBeenCalledWith('owner-token', 'POST', `/owner/stores/${BILLING_STORE}/checkout`, { priceId: PRICE }, 'idem-key-0001')
    expect(billing.portalLink).toHaveBeenCalledWith(identity, 'PAY')

    owner.mockResolvedValueOnce({ ...(await owner()), checkout: { kind: 'REDIRECT', url: 'javascript:alert(1)' } })
    await expect(service.checkout(STORE, PRICE, 'idem-key-0002')).rejects.toMatchObject({ code: 'BILLING_UNAVAILABLE' })
  })

  it('renews the permit as soon as the payment is approved', async () => {
    const owner = jest.fn(async () => ({ attemptId: ATTEMPT, status: 'APPROVED', coverageEndsAt: new Date(T0 + 35 * DAY).toISOString() }))
    const { service, billing } = setup({ billing: { owner: owner as unknown as BillingApi['owner'] } })

    await service.completeEnrollment(STORE, assertion)
    billing.entitlement.mockResolvedValueOnce({ permit: permit({ seq: 2, status: 'ACTIVE', coverageEndsAt: new Date(T0 + 35 * DAY).toISOString(), entitledUntil: new Date(T0 + 35 * DAY).toISOString() }) })
    expect(await service.attempt(STORE, ATTEMPT)).toMatchObject({ status: 'APPROVED' })
    expect((await service.status(STORE, { isOwner: true })).state).toBe('ACTIVE')
  })
})

describe('LicenseService · unknown attempt', () => {
  it('reports NOT_FOUND only when billing says so; a bare 404 or an outage never discards the payment', async () => {
    const owner = jest.fn()
    const { service } = setup({ billing: { owner: owner as unknown as BillingApi['owner'] } })

    await service.completeEnrollment(STORE, assertion)
    owner.mockRejectedValueOnce(new BillingHttpError(404, 'NOT_FOUND', 'x'))
    expect(await service.attempt(STORE, ATTEMPT)).toMatchObject({ status: 'NOT_FOUND', licenseRenewed: null })
    owner.mockRejectedValueOnce(new BillingHttpError(404, null, 'x'))
    await expect(service.attempt(STORE, ATTEMPT)).rejects.toBeDefined()
    owner.mockRejectedValueOnce(new BillingHttpError(503, null, 'x'))
    await expect(service.attempt(STORE, ATTEMPT)).rejects.toMatchObject({ code: 'BILLING_UNAVAILABLE' })
  })
})

describe('LicenseService · audit fixes', () => {
  const flush = async () => await new Promise(resolve => setTimeout(resolve, 0))
  const blockedPermit = (seq: number) => permit({ seq, allowed: false, status: 'CANCELED', reason: 'CANCELED' })

  it('persists the trusted time (bounded) so a restart with the clock set back offline cannot extend the permit', async () => {
    const { service, repo, billing, advance } = setup()

    await service.completeEnrollment(STORE, assertion)
    billing.entitlement.mockRejectedValue(new Error('offline'))
    const save = jest.spyOn(repo, 'save')

    advance(30_000)
    await service.assertSale(STORE)
    await flush()
    expect(save).not.toHaveBeenCalledWith(STORE, expect.objectContaining({ maxTrustedTimeMs: expect.any(Number) }))
    advance(6 * DAY)
    await expect(service.assertSale(STORE)).rejects.toMatchObject({ code: 'LICENSE_REQUIRED' })
    await flush()
    expect(repo.rows.get(STORE)?.maxTrustedTimeMs).toBe(T0 + 30_000 + 6 * DAY)

    // Restart: a new service over the same rows, with the device clock set back to day 1.
    const restarted = new LicenseService({
      billing, repo, identityFor: () => identity, storeName: async () => 'Remo comidas', hasOpenWork: async () => false, hasOpenOrders: async () => false,
      config: { issuer: ISSUER, trustedJwks: jwks, allowRemoteJwks: false, mode: 'ENFORCE' },
      now: () => new Date(T0 + DAY)
    })

    await expect(restarted.assertSale(STORE)).rejects.toMatchObject({ code: 'LICENSE_REQUIRED' })
  })

  it('a store still blocked after a fresh permit does not call billing on every sale', async () => {
    const { service, billing, advance } = setup()

    await service.completeEnrollment(STORE, assertion)
    billing.entitlement.mockResolvedValue({ permit: blockedPermit(2) })
    advance(2 * 3_600_000)
    await service.assertSale(STORE)
    await flush()
    expect(billing.entitlement).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 5; i++) {
      await expect(service.assertSale(STORE)).rejects.toMatchObject({ code: 'LICENSE_REQUIRED' })
      await service.status(STORE, { isOwner: true })
    }
    await flush()
    expect(billing.entitlement).toHaveBeenCalledTimes(1)
    advance(5 * 60_000 + 1)
    await expect(service.assertSale(STORE)).rejects.toMatchObject({ code: 'LICENSE_REQUIRED' })
    await flush()
    expect(billing.entitlement).toHaveBeenCalledTimes(2)
  })

  it('a retry scheduled while the clock ran ahead does not hold the renewal once the clock is corrected', async () => {
    const { service, billing, advance } = setup()

    await service.completeEnrollment(STORE, assertion)
    billing.entitlement.mockRejectedValue(new Error('offline'))
    advance(365 * DAY)
    await expect(service.assertSale(STORE)).rejects.toMatchObject({ code: 'LICENSE_REQUIRED' })
    await flush()
    expect(billing.entitlement).toHaveBeenCalledTimes(1)

    advance(-364 * DAY)
    await expect(service.assertSale(STORE)).rejects.toMatchObject({ code: 'LICENSE_REQUIRED' })
    await flush()
    expect(billing.entitlement).toHaveBeenCalledTimes(2)
    // The usual wait applies again from the corrected clock.
    advance(5 * 60_000 - 1)
    await expect(service.assertSale(STORE)).rejects.toMatchObject({ code: 'LICENSE_REQUIRED' })
    await flush()
    expect(billing.entitlement).toHaveBeenCalledTimes(2)
  })

  it('records why the enrollment ended without a permit', async () => {
    const { service, billing } = setup({
      billing: {
        activateTrial: jest.fn(async () => { throw new BillingHttpError(503, null, 'Servicio de suscripciones ocupado') }),
        entitlement: jest.fn(async () => { throw new BillingHttpError(503, null, 'Servicio de suscripciones ocupado') })
      }
    })
    const status = await service.completeEnrollment(STORE, assertion)

    expect(status).toMatchObject({ enrolled: true, lastError: 'Servicio de suscripciones ocupado' })
    expect(billing.entitlement).toHaveBeenCalledTimes(1)
  })

  it('charges what was open while the trial could not start (NO_TRIAL offline), past the grace too', async () => {
    const noTrial = permit({ allowed: false, status: 'NONE', reason: 'NO_TRIAL', entitledUntil: null, trialEndsAt: null })
    const offline = jest.fn(async () => { throw new Error('offline') })
    const { service, billing, advance } = setup({ billing: { activateTrial: offline, entitlement: jest.fn(async () => ({ permit: noTrial })) } as never })

    await service.completeEnrollment(STORE, assertion)
    billing.entitlement.mockRejectedValue(new Error('offline'))
    advance(3 * 3_600_000)
    const gate = await service.gate(STORE)

    expect((await service.status(STORE, { isOwner: true })).state).toBe('BLOCKED_NO_LICENSE')
    expect(gate.settleOrder(new Date(T0 - DAY))).toBeNull()
    expect(gate.openOrder(new Date(T0 - DAY))).toBe(gate.newSale)
  })

  it('starts the trial on refresh when the enrollment ended without it (NO_TRIAL)', async () => {
    const noTrial = permit({ allowed: false, status: 'NONE', reason: 'NO_TRIAL' })
    const { service, billing } = setup({
      billing: {
        activateTrial: jest.fn(async () => { throw new BillingHttpError(503, null, 'busy') }),
        entitlement: jest.fn(async () => ({ permit: noTrial }))
      }
    })

    expect((await service.completeEnrollment(STORE, assertion)).state).toBe('BLOCKED_NO_LICENSE')
    billing.activateTrial.mockResolvedValue({ permit: permit({ seq: 2 }) })
    await service.refresh(STORE)
    expect(billing.activateTrial).toHaveBeenCalledTimes(2)
    await expect(service.assertSale(STORE)).resolves.toBeUndefined()
    expect((await service.status(STORE, { isOwner: true })).state).toBe('TRIALING')
  })

  it('two concurrent first calls load the store row once', async () => {
    const { service, repo } = setup()
    const find = jest.spyOn(repo, 'find')

    await Promise.all([service.status(STORE, { isOwner: true }), service.status(STORE, { isOwner: true })])
    expect(find).toHaveBeenCalledTimes(1)
  })
})

describe('LicenseService · audit round 2', () => {
  const flush = async () => await new Promise(resolve => setTimeout(resolve, 0))
  const HOUR = 3_600_000
  const secs = (ms: number) => Math.floor(ms / 1000)

  it('a clock that jumped one year ahead blocks, and once corrected a fresh cloud permit re-anchors it', async () => {
    const { service, repo, billing, advance } = setup()

    await service.completeEnrollment(STORE, assertion)
    billing.entitlement.mockRejectedValue(new Error('offline'))
    advance(365 * DAY)
    await expect(service.assertSale(STORE)).rejects.toMatchObject({ code: 'LICENSE_REQUIRED' })
    await flush()
    expect(repo.rows.get(STORE)?.maxTrustedTimeMs).toBe(T0 + 365 * DAY)
    advance(-365 * DAY + HOUR)
    await expect(service.assertSale(STORE)).rejects.toMatchObject({ code: 'LICENSE_REQUIRED' })
    const iat = secs(T0 + HOUR)

    billing.entitlement.mockResolvedValue({ permit: permit({ seq: 2, iat, nbf: iat - 60 }) })
    await service.refresh(STORE)
    expect(repo.rows.get(STORE)?.maxTrustedTimeMs).toBe(T0 + HOUR)
    await expect(service.assertSale(STORE)).resolves.toBeUndefined()
  })

  it('open orders of a blocked store: only opened before the cutoff and within openOrdersGraceSeconds (2 h)', async () => {
    const { service, billing, advance } = setup()

    await service.completeEnrollment(STORE, assertion)
    billing.entitlement.mockRejectedValue(new Error('offline'))
    const cutoff = T0 + 5 * DAY // entitledUntil of the trial permit

    advance(5 * DAY + HOUR)
    const gate = await service.gate(STORE)

    expect(gate.newSale).toMatch(/prueba gratis terminó/)
    expect(gate.openOrder(new Date(cutoff - DAY))).toBeNull()
    expect(gate.openOrder(new Date(cutoff + 10 * 60_000))).toBe(gate.newSale)
    expect(gate.settleOrder(new Date(cutoff - DAY))).toBeNull()
    expect(gate.settleOrder(new Date(cutoff + 10 * 60_000))).toBe(gate.newSale)
    advance(HOUR + 1000)
    expect((await service.gate(STORE)).openOrder(new Date(cutoff - DAY))).toBe(gate.newSale)
    expect((await service.gate(STORE)).settleOrder(new Date(cutoff - DAY))).toBe(gate.newSale)
  })

  it('without a permit (never activated, or revoked) what was open may be charged, but nothing added', async () => {
    const { service, billing } = setup()
    const expectOnlyCharge = async () => {
      const gate = await service.gate(STORE)

      expect(gate.newSale).toMatch(/aún no tiene un plan/)
      expect(gate.settleOrder(new Date(T0 - DAY))).toBeNull()
      expect(gate.openOrder(new Date(T0 - DAY))).toBe(gate.newSale)
    }

    await expectOnlyCharge()
    await service.completeEnrollment(STORE, assertion)
    billing.entitlement.mockRejectedValue(new BillingHttpError(403, 'INSTALLATION_REVOKED', 'revocada'))
    await expect(service.refresh(STORE)).rejects.toMatchObject({ code: 'LICENSE_REQUIRED' })
    await expectOnlyCharge()
  })

  describe('a saved permit that does not verify', () => {
    const stored = async () => {
      const context = setup()
      const forged = permit({}, generateKeyPairSync('ed25519').privateKey)

      await context.repo.save(STORE, { installationId: INSTALLATION, billingStoreId: BILLING_STORE, permit: forged, permitSeq: 1 })

      return context
    }

    it('is LICENSE_UNVERIFIED: no new sales, but changes and charging what was open; a valid permit recovers it', async () => {
      const { service, billing, hasOpenWork } = await stored()

      billing.entitlement.mockRejectedValueOnce(new Error('offline'))
      expect(await service.status(STORE, { isOwner: true })).toMatchObject({ state: 'LICENSE_UNVERIFIED', enrolled: true, salesBlocked: true, openWork: false })
      expect(hasOpenWork).not.toHaveBeenCalled()
      await expect(service.writeBlock(STORE, 'createClients')).resolves.toBeNull()
      const gate = await service.gate(STORE)

      expect(gate.newSale).toMatch(/No pudimos verificar/)
      expect(gate.openOrder(new Date(T0 - DAY))).toBe(gate.newSale)
      expect(gate.settleOrder(new Date(T0 - DAY))).toBeNull()
      await service.refresh(STORE)
      await expect(service.assertSale(STORE)).resolves.toBeUndefined()
      expect((await service.status(STORE, { isOwner: true })).state).toBe('TRIALING')
    })

    it('of another installation it counts as never activated here', async () => {
      const { service, repo } = await stored()

      await repo.save(STORE, { installationId: 'other-installation' })
      expect(await service.status(STORE, { isOwner: true })).toMatchObject({ state: 'BLOCKED_NO_LICENSE', enrolled: false })
    })

    it('ends without a plan once the installation is revoked', async () => {
      const { service, billing } = await stored()

      billing.entitlement.mockRejectedValue(new BillingHttpError(403, 'INSTALLATION_REVOKED', 'revocada'))
      await expect(service.refresh(STORE)).rejects.toMatchObject({ code: 'LICENSE_REQUIRED' })
      expect((await service.status(STORE, { isOwner: true })).state).toBe('BLOCKED_NO_LICENSE')
      await expect(service.writeBlock(STORE, 'createClients')).resolves.toMatch(/aún no tiene un plan/)
    })
  })

  describe('openWork', () => {
    const openWork = async (service: LicenseService) => (await service.status(STORE, { isOwner: false })).openWork

    it('without a plan it tells whether the store left something open; a failed read counts as open', async () => {
      const { service, hasOpenWork } = setup()

      expect(await openWork(service)).toBe(false)
      hasOpenWork.mockResolvedValueOnce(true)
      expect(await openWork(service)).toBe(true)
      expect(hasOpenWork).toHaveBeenCalledWith(STORE, null)
      await service.status(STORE, { isOwner: false, userId: 'u-1' })
      expect(hasOpenWork).toHaveBeenLastCalledWith(STORE, 'u-1')
      const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)

      hasOpenWork.mockRejectedValueOnce(new Error('SQLITE_BUSY'))
      expect(await openWork(service)).toBe(true)
      expect(log).toHaveBeenCalledWith(expect.stringContaining('open work'), 'SQLITE_BUSY')
      log.mockRestore()
    })

    it('without a plan a cash shift is opened only to charge the orders left open', async () => {
      const { service, hasOpenOrders } = setup()

      await expect(service.writeBlock(STORE, 'openCashSession')).resolves.toMatch(/aún no tiene un plan/)
      hasOpenOrders.mockResolvedValue(true)
      await expect(service.writeBlock(STORE, 'openCashSession')).resolves.toBeNull()
      await expect(service.writeBlock(STORE, 'createClients')).resolves.toMatch(/aún no tiene un plan/)
    })

    it('is not read in OBSERVE, with a plan, nor once the plan ended', async () => {
      const observed = setup({ mode: 'OBSERVE' })
      const enforced = setup()

      for (const { hasOpenWork } of [observed, enforced]) hasOpenWork.mockResolvedValue(true)
      expect(await openWork(observed.service)).toBe(false)
      await enforced.service.completeEnrollment(STORE, assertion)
      expect(await openWork(enforced.service)).toBe(false)
      enforced.billing.entitlement.mockRejectedValue(new Error('offline'))
      enforced.advance(5 * DAY)
      expect(await enforced.service.status(STORE, { isOwner: false })).toMatchObject({ state: 'BLOCKED_TRIAL_EXPIRED', salesBlocked: true, openWork: false })
      expect(observed.hasOpenWork).not.toHaveBeenCalled()
      expect(enforced.hasOpenWork).not.toHaveBeenCalled()
    })
  })

  it('OBSERVE never blocks open orders nor new sales', async () => {
    const { service } = setup({ mode: 'OBSERVE' })
    const gate = await service.gate(STORE)

    expect(gate.newSale).toBeNull()
    expect(gate.openOrder(new Date(0))).toBeNull()
  })

  it('a technical failure of our own never stops the register (logged, sale allowed)', async () => {
    const { service, repo } = setup()

    jest.spyOn(repo, 'find').mockRejectedValue(new Error('db down'))
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)

    await expect(service.assertSale(STORE)).resolves.toBeUndefined()
    expect((await service.gate(STORE)).openOrder(new Date(0))).toBeNull()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('licensing'), 'db down')
    error.mockRestore()
  })

  it('stores the clock-skew message when billing rejects the device token for the clock', async () => {
    const { service, repo, billing } = setup()

    await service.completeEnrollment(STORE, assertion)
    billing.entitlement.mockRejectedValue(new LicensingError('CONFLICT', CLOCK_SKEW_MESSAGE))
    await expect(service.refresh(STORE)).rejects.toMatchObject({ message: CLOCK_SKEW_MESSAGE })
    expect(repo.rows.get(STORE)?.lastError).toBe(CLOCK_SKEW_MESSAGE)
  })

  it('an approved payment that this device could not reflect says so (never offer to pay again)', async () => {
    const owner = jest.fn(async () => ({ attemptId: ATTEMPT, status: 'APPROVED', coverageEndsAt: null }))
    const { service, billing, repo } = setup({ billing: { owner: owner as unknown as BillingApi['owner'] } })

    await service.completeEnrollment(STORE, assertion)
    billing.entitlement.mockRejectedValueOnce(new BillingHttpError(503, null, 'ocupado'))
    expect(await service.attempt(STORE, ATTEMPT)).toMatchObject({ status: 'APPROVED', licenseRenewed: false, renewalError: 'ocupado' })
    billing.entitlement.mockResolvedValueOnce({ permit: permit({ seq: 3, allowed: false, status: 'CANCELED', reason: 'CANCELED' }) })
    const stale = await service.attempt(STORE, ATTEMPT)

    expect(stale).toMatchObject({ licenseRenewed: false, renewalError: expect.stringContaining('No pagues de nuevo') })
    expect(repo.rows.get(STORE)?.lastError).toBe(stale.renewalError)
    billing.entitlement.mockResolvedValueOnce({ permit: permit({ seq: 4 }) })
    expect(await service.attempt(STORE, ATTEMPT)).toMatchObject({ licenseRenewed: true, renewalError: null })
  })
})

describe('LicenseService · enrollment with the clock off', () => {
  it('keeps the clock-skew message as lastError', async () => {
    const { service, repo, billing } = setup()

    billing.enroll.mockRejectedValueOnce(new LicensingError('CONFLICT', CLOCK_SKEW_MESSAGE))
    await expect(service.completeEnrollment(STORE, assertion)).rejects.toMatchObject({ message: CLOCK_SKEW_MESSAGE })
    expect(repo.rows.get(STORE)?.lastError).toBe(CLOCK_SKEW_MESSAGE)
  })
})

describe('LicenseService · refusals of a new payment', () => {
  it.each([
    [409, 'PAYMENT_IN_PROGRESS', 'CONFLICT', /en proceso/],
    [409, 'PAYMENT_ALREADY_APPROVED', 'CONFLICT', /ya fue aprobado/],
    [503, 'PROVIDER_UNAVAILABLE', 'BILLING_UNAVAILABLE', /pasarela/]
  ])('%s %s explains what to do', async (status, code, expected, message) => {
    const owner = jest.fn(async () => { throw new BillingHttpError(status, code, 'raw') })
    const { service } = setup({ billing: { owner } as unknown as Partial<BillingApi> })

    await service.completeEnrollment(STORE, assertion)
    await expect(service.checkout(STORE, PRICE, 'idem-key-0003')).rejects.toMatchObject({ code: expected, message: expect.stringMatching(message) })
  })

  it('renews the license when an earlier link turned out to be paid', async () => {
    const owner = jest.fn(async () => { throw new BillingHttpError(409, 'PAYMENT_ALREADY_APPROVED', 'raw') })
    const { service, billing } = setup({ billing: { owner } as unknown as Partial<BillingApi> })

    await service.completeEnrollment(STORE, assertion)
    const coverage = new Date(T0 + 35 * DAY).toISOString()

    // Not credited yet when the checkout asks; credited by the refusal itself.
    billing.entitlement.mockResolvedValueOnce({ permit: permit() })
    billing.entitlement.mockResolvedValueOnce({ permit: permit({ seq: 2, status: 'ACTIVE', coverageEndsAt: coverage, entitledUntil: coverage }) })
    await expect(service.checkout(STORE, PRICE, 'idem-key-0004')).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('ya fue aprobado') })
    expect(owner).toHaveBeenCalledTimes(1)
    expect((await service.status(STORE, { isOwner: true })).state).toBe('ACTIVE')
  })

  it('passes the end of the link through, and null when an older billing does not send it', async () => {
    const expiresAt = new Date(T0 + 3_600_000).toISOString()
    const owner = jest.fn().mockResolvedValueOnce({ attemptId: ATTEMPT, status: 'CREATED', expiresAt }).mockResolvedValueOnce({ attemptId: ATTEMPT, status: 'CREATED' })
    const { service } = setup({ billing: { owner } as unknown as Partial<BillingApi> })

    await service.completeEnrollment(STORE, assertion)
    expect(await service.attempt(STORE, ATTEMPT)).toMatchObject({ expiresAt })
    expect(await service.attempt(STORE, ATTEMPT)).toMatchObject({ expiresAt: null })
  })

  describe('license behind a payment already credited', () => {
    const paid = new Date(T0 + 35 * DAY).toISOString()
    const accepted = {
      attemptId: ATTEMPT, status: 'CREATED', amountCents: 2_990_000, currency: 'COP', price: { label: 'Mensual' }, expiresAt: paid,
      checkout: { kind: 'REDIRECT', url: 'https://checkout.wompi.co/p/?x=1' }
    }
    const open = async (fresh: Record<string, unknown>) => {
      const owner = jest.fn(async () => accepted)
      const context = setup({ billing: { owner } as unknown as Partial<BillingApi> })

      await context.service.completeEnrollment(STORE, assertion)
      context.billing.entitlement.mockResolvedValue({ permit: permit({ seq: 2, ...fresh }) })

      return { ...context, owner }
    }

    it.each([
      ['ACTIVE', { status: 'ACTIVE', coverageEndsAt: paid, entitledUntil: paid }],
      ['TRIALING already paid', { status: 'TRIALING', coverageEndsAt: paid }]
    ])('%s: refuses without creating a payment', async (_name, fresh) => {
      const { service, owner } = await open(fresh)

      await expect(service.checkout(STORE, PRICE, 'idem-key-0005')).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('ya está pagado') })
      expect(owner).not.toHaveBeenCalled()
      expect((await service.status(STORE, { isOwner: true })).coverageEndsAt).toBe(paid)
    })

    const ended = new Date(T0 - DAY).toISOString()

    it.each([
      ['trial without a payment', {}],
      ['trial with an old coverage', { coverageEndsAt: ended }],
      ['grace period', { status: 'PAST_DUE', coverageEndsAt: ended }],
      ['expired trial', { allowed: false, status: 'TRIAL_EXPIRED', reason: 'TRIAL_EXPIRED' }],
      ['unpaid', { allowed: false, status: 'PAST_DUE', reason: 'UNPAID', coverageEndsAt: ended, entitledUntil: ended }],
      ['canceled', { allowed: false, status: 'CANCELED', reason: 'CANCELED' }]
    ])('%s: the payment goes on', async (_name, fresh) => {
      const { service, owner } = await open(fresh)

      expect(await service.checkout(STORE, PRICE, 'idem-key-0006')).toMatchObject({ attemptId: ATTEMPT, amountCents: 2_990_000 })
      expect(owner).toHaveBeenCalledTimes(1)
    })

    it('charges nothing when the license cannot be refreshed, and works on the next try', async () => {
      const { service, owner, billing } = await open({})

      billing.entitlement.mockRejectedValueOnce(new LicensingError('BILLING_UNAVAILABLE', 'sin red'))
      await expect(service.checkout(STORE, PRICE, 'idem-key-0007')).rejects.toMatchObject({ code: 'BILLING_UNAVAILABLE', message: expect.stringContaining('No se creó ningún pago') })
      expect(owner).not.toHaveBeenCalled()
      await expect(service.checkout(STORE, PRICE, 'idem-key-0008')).resolves.toMatchObject({ attemptId: ATTEMPT })
    })
  })

  it.each([
    ['PAID', true, null],
    [undefined, true, null],
    ['VOIDED', false, expect.stringContaining('está en revisión')]
  ])('approved during the trial with obligation %s: licenseRenewed %s', async (obligationStatus, licenseRenewed, renewalError) => {
    const owner = jest.fn(async () => ({ attemptId: ATTEMPT, status: 'APPROVED', obligationStatus }))
    const { service, repo } = setup({ billing: { owner } as unknown as Partial<BillingApi> })

    await service.completeEnrollment(STORE, assertion)
    expect(await service.attempt(STORE, ATTEMPT)).toMatchObject({ licenseRenewed, renewalError })
    expect(repo.rows.get(STORE)?.lastError).toEqual(renewalError)
  })
})

describe('LicenseService · renewal', () => {
  const COVERAGE = new Date(T0 + 30 * DAY).toISOString()
  /** Billing as it behaves: remembers the state, and answers a repeated key with its first answer. */
  const billingOf = () => {
    const state = { canceled: false, changes: 0, storeId: BILLING_STORE, failRead: false }
    const answered = new Map<string, unknown>()
    const owner = jest.fn(async (token: string, method: string, path: string, body?: unknown, key?: string): Promise<unknown> => {
      if (method === 'GET') {
        if (state.failRead) throw new LicensingError('BILLING_UNAVAILABLE', 'raw')

        return { storeId: state.storeId, accessEndsAt: COVERAGE, subscription: { cancelAtPeriodEnd: state.canceled, coverageEndsAt: COVERAGE } }
      }
      if (token !== 'token-MANAGE' || !path.endsWith(`/${BILLING_STORE}/renewal`)) throw new BillingHttpError(403, 'FORBIDDEN', 'raw')
      if (!answered.has(key!)) {
        const canceled = !(body as { renew: boolean }).renew

        if (state.canceled !== canceled) state.changes++
        state.canceled = canceled
        answered.set(key!, { renew: !canceled })
      }

      return answered.get(key!)
    })
    let scope = ''
    const context = setup({ billing: {
      owner: owner as unknown as BillingApi['owner'],
      portalLink: jest.fn(async (_identity: DeviceIdentity, requested: string) => { scope = requested

 return { code: 'link-code-0123456789' } }),
      exchangePortalLink: jest.fn(async () => ({ token: `token-${scope}`, expiresAt: new Date(T0 + 300_000).toISOString(), storeId: BILLING_STORE, scope }))
    } as unknown as Partial<BillingApi> })

    return { ...context, owner, state }
  }

  it('cancels and resumes keeping the paid term, with a session of its own scope', async () => {
    const { service, billing, state } = billingOf()

    await service.completeEnrollment(STORE, assertion)
    expect(await service.renewal(STORE)).toEqual({ renews: true, coverageEndsAt: COVERAGE, accessEndsAt: COVERAGE })
    expect(await service.setRenewal(STORE, false, 'renewal-key-1')).toEqual({ renews: false, coverageEndsAt: COVERAGE, accessEndsAt: COVERAGE })
    expect(await service.setRenewal(STORE, true, 'renewal-key-2')).toMatchObject({ renews: true })
    expect(state.changes).toBe(2)
    expect(billing.portalLink.mock.calls.map(call => call[1])).toEqual(['PAY', 'MANAGE'])
  })

  it('a repeated request changes nothing again and answers the current state, not the old answer', async () => {
    const { service, state } = billingOf()

    await service.completeEnrollment(STORE, assertion)
    await service.setRenewal(STORE, false, 'renewal-key-1')
    expect(await service.setRenewal(STORE, false, 'renewal-key-1')).toMatchObject({ renews: false })
    await service.setRenewal(STORE, true, 'renewal-key-2')
    expect(await service.setRenewal(STORE, false, 'renewal-key-1')).toMatchObject({ renews: true })
    expect(state.changes).toBe(2)
  })

  it('without an answer it never says that nothing changed, nor that it changed', async () => {
    const { service, owner, state } = billingOf()

    await service.completeEnrollment(STORE, assertion)
    owner.mockRejectedValueOnce(new LicensingError('BILLING_UNAVAILABLE', 'No hay conexión'))
    await expect(service.setRenewal(STORE, false, 'renewal-key-1')).rejects.toMatchObject({ code: 'BILLING_UNAVAILABLE', message: expect.stringContaining('No pudimos confirmar el cambio') })
    state.failRead = true
    await expect(service.setRenewal(STORE, false, 'renewal-key-1')).rejects.toMatchObject({ message: expect.stringContaining('No pudimos confirmar el cambio') })
    state.failRead = false
    expect(await service.setRenewal(STORE, false, 'renewal-key-1')).toMatchObject({ renews: false })
    expect(state.changes).toBe(1)
  })

  it('needs an enrolled store and a valid key, and rejects the state of another store', async () => {
    const { service, owner, state } = billingOf()

    await expect(service.setRenewal(STORE, false, 'renewal-key-1')).rejects.toMatchObject({ code: 'INVALID_STATE' })
    await service.completeEnrollment(STORE, assertion)
    await expect(service.setRenewal(STORE, false, 'x')).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(owner).not.toHaveBeenCalled()
    state.storeId = '99999999-9999-4999-8999-999999999999'
    await expect(service.renewal(STORE)).rejects.toMatchObject({ code: 'BILLING_UNAVAILABLE' })
  })

  it('a payment in progress explains why it was not canceled', async () => {
    const { service, owner } = billingOf()

    await service.completeEnrollment(STORE, assertion)
    owner.mockRejectedValueOnce(new BillingHttpError(409, 'PAYMENT_IN_PROGRESS', 'raw'))
    await expect(service.setRenewal(STORE, false, 'renewal-key-1')).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringMatching(/en proceso/) })
  })
})
