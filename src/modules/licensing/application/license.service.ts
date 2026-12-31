import { randomUUID } from 'crypto'

import {
 BLOCK_MESSAGES, LicensingError, type LicensingMode, OPEN_GATE, type SaleGate,saleVerdict
} from '../domain/license'
import {
  evaluatePermit, isOlder, type Jwks, type LicenseDecision, PermitRejectedError, type StoredPermit,
trustedNow, UnknownKeyError, verifyPermit
} from '../domain/permit'
import {
 type BillingApi, BillingHttpError, type CatalogPrice
} from '../infrastructure/billing-client'
import type { DeviceIdentity } from '../infrastructure/device-identity'

export interface LicenseRow {
  idStore: string
  installationId: string | null
  billingStoreId: string | null
  ownerEmail: string | null
  permit: string | null
  permitSeq: number | null
  permitIat: number | null
  maxTrustedTimeMs: number
  lastRefreshAt: Date | null
  lastError: string | null
}

export type LicenseRowPatch = Partial<Omit<LicenseRow, 'idStore'>>

export interface LicenseRepository {
  find: (idStore: string) => Promise<LicenseRow | null>
  save: (idStore: string, patch: LicenseRowPatch) => Promise<LicenseRow>
}

export interface LicensingConfig {
  /** api_transactions: issuer of the permits. */
  issuer: string
  /** Trusted public keys shipped with the installer (pinning). */
  trustedJwks: Jwks | null
  /** Development only: download the JWKS when no key is pinned. */
  allowRemoteJwks: boolean
  mode: LicensingMode
}

export interface LicensingPorts {
  billing: BillingApi
  repo: LicenseRepository
  identityFor: (idStore: string) => DeviceIdentity
  storeName: (idStore: string) => Promise<string>
  /** Something left open to finish: an active tab, a parked order or a cash shift not closed. */
  hasOpenWork: (idStore: string, userId: string | null) => Promise<boolean>
  /** Tabs or parked orders still to be charged. */
  hasOpenOrders: (idStore: string) => Promise<boolean>
  config: LicensingConfig
  now?: () => Date
}

export interface LicenseStatus {
  licensing: 'ENABLED' | 'DISABLED'
  mode: LicensingMode
  enrolled: boolean
  state: string
  commercialAllowed: boolean
  /** A new sale would be rejected right now. */
  salesBlocked: boolean
  /** Without a plan, something was left open that the store may still finish. */
  openWork: boolean
  message: string | null
  trialEndsAt: string | null
  entitledUntil: string | null
  coverageEndsAt: string | null
  planCode: string | null
  ownerEmail: string | null
  lastError: string | null
}

type OwnerScope = 'PAY' | 'MANAGE'

/** Whether the owner keeps the plan after the paid term. Every period is paid by hand: nothing is ever charged alone. */
export interface LicenseRenewal {
  /** false: the owner said the plan will not be renewed. */
  renews: boolean
  /** Paid until; null when nothing has been paid yet. */
  coverageEndsAt: string | null
  /** The store may sell until then. */
  accessEndsAt: string | null
}

interface Entry {
  row: LicenseRow | null
  stored: StoredPermit | null
  /** One owner session per scope: paying never holds the wider one. */
  ownerTokens: Partial<Record<OwnerScope, { token: string, expiresAt: number }>>
  nextRefreshAt: number
}

const REFRESH_RETRY_MS = 5 * 60_000
/** Trusted time advanced by sales/status is persisted at most once per this interval (bounded writes). */
const TRUSTED_TIME_PERSIST_MS = 60_000
/** A fresh cloud permit re-anchors the trusted time: the local clock is believed at most this far past its iat. */
const CLOUD_CLOCK_TOLERANCE_MS = 5 * 60_000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const decodePayload = (token: string): Record<string, unknown> | null => {
  try {
    const value = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as unknown

    return value && typeof value === 'object' ? value as Record<string, unknown> : null
  } catch {
    return null
  }
}
/** Message safe to store and show the owner (never a raw stack or unknown error text). */
const safeErrorMessage = (error: unknown, fallback: string): string =>
  (error instanceof LicensingError || error instanceof BillingHttpError || error instanceof PermitRejectedError ? error.message : fallback).slice(0, 300)
const invalidBillingResponse = (): LicensingError =>
  new LicensingError('BILLING_UNAVAILABLE', 'No se pudo validar la respuesta del servicio de suscripciones')
const isCents = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const isText = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
/** What the owner reads for the refusals of billing they can act on. */
const BILLING_MESSAGES: Record<string, string> = {
  PAYMENT_IN_PROGRESS: 'Ya hay un pago en proceso. No pagues de nuevo: espera unos minutos a que se confirme.',
  PAYMENT_ALREADY_APPROVED: 'Tu pago anterior ya fue aprobado. No pagues de nuevo.',
  PRICE_NOT_AVAILABLE: 'Ese plan ya no está disponible. Recarga la página para ver los precios actuales.',
  REQUEST_IN_PROGRESS: 'La solicitud anterior sigue en proceso. Espera unos segundos y revisa el estado de tu plan.',
  SUBSCRIPTION_NOT_FOUND: 'Este comercio todavía no tiene un plan.',
  PROVIDER_UNAVAILABLE: 'La pasarela de pago no responde. Inténtalo en unos minutos.'
}
/** Checkout URL: https only (http on loopback for billing's local sandbox, never in production), without credentials. */
const safeCheckoutUrl = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.length > 4096) return null
  let url: URL

  try { url = new URL(value) } catch { return null }
  const local = process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)

  return (url.protocol === 'https:' || local) && !url.username && !url.password ? url.toString() : null
}

/**
 * Subscription license of each store hosted by this server: enrollment with the broker identity,
 * signed permit, lazy renewal and the sale guard. Without billing configured (development) it never restricts.
 */
export class LicenseService {
  private readonly entries = new Map<string, Entry>()

  /** First load in flight per store: concurrent first calls share it instead of creating two entries. */
  private readonly loading = new Map<string, Promise<Entry>>()

  private readonly locks = new Map<string, Promise<unknown>>()

  private jwks: Jwks | null

  private wouldBlockCount = 0

  constructor (private readonly ports: LicensingPorts | null) {
    this.jwks = ports?.config.trustedJwks ?? null
  }

  get enabled (): boolean { return this.ports !== null && this.ports.config.mode !== 'OFF' }

  private now (): Date { return this.ports?.now?.() ?? new Date() }

  private requirePorts (): LicensingPorts {
    if (!this.ports || this.ports.config.mode === 'OFF') throw new LicensingError('INVALID_STATE', 'Las suscripciones no están configuradas en este equipo')

    return this.ports
  }

  /** Serializes enrollment/refresh per store (two concurrent refreshes would race on seq). */
  private async locked<T> (idStore: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(idStore) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(fn)

    this.locks.set(idStore, run)
    try {
      return await run
    } finally {
      if (this.locks.get(idStore) === run) this.locks.delete(idStore)
    }
  }

  private expected (idStore: string, entry: Entry) {
    const ports = this.requirePorts()

    return { issuer: ports.config.issuer, storeId: entry.row?.billingStoreId ?? '', installationId: ports.identityFor(idStore).installationId }
  }

  private isEnrolled (idStore: string, entry: Entry): boolean {
    return Boolean(this.ports && entry.row?.billingStoreId && entry.row.installationId === this.ports.identityFor(idStore).installationId)
  }

  /** Loads the store row once; the stored permit is re-verified, never trusted from columns. */
  private async entry (idStore: string): Promise<Entry> {
    const cached = this.entries.get(idStore)

    if (cached) return cached
    let pending = this.loading.get(idStore)

    if (!pending) {
      pending = this.loadEntry(idStore)
      this.loading.set(idStore, pending)
      // Removed once settled: a rejected load is retried by the next call.
      pending.then(() => this.loading.delete(idStore), () => this.loading.delete(idStore))
    }

    return await pending
  }

  private async loadEntry (idStore: string): Promise<Entry> {
    const ports = this.requirePorts()
    const row = await ports.repo.find(idStore)
    const entry: Entry = { row, stored: null, ownerTokens: {}, nextRefreshAt: 0 }

    if (row?.permit && row.billingStoreId && row.installationId === ports.identityFor(idStore).installationId) {
      if (!this.jwks && ports.config.allowRemoteJwks) this.jwks = await ports.billing.jwks().catch(() => null)
      try {
        const claims = verifyPermit(row.permit, this.jwks ?? { keys: [] }, this.expected(idStore, entry))

        entry.stored = { token: row.permit, claims, maxTrustedTimeMs: Number(row.maxTrustedTimeMs) || 0 }
      } catch {
        // Unverifiable locally (no pinned key yet): LICENSE_UNVERIFIED until the next refresh brings a valid one.
        entry.stored = null
      }
    }
    this.entries.set(idStore, entry)

    return entry
  }

  private decide (idStore: string, entry: Entry): LicenseDecision {
    // A saved permit that does not verify is not a missing plan: sales stop, but the store did activate one.
    if (!entry.stored && entry.row?.permit && this.isEnrolled(idStore, entry)) {
      return { state: 'LICENSE_UNVERIFIED', commercialAllowed: false, enforced: true, cutoffAt: null, refreshDue: true }
    }
    const now = trustedNow(entry.stored, this.now())

    if (entry.stored && now.getTime() > entry.stored.maxTrustedTimeMs) {
      entry.stored = { ...entry.stored, maxTrustedTimeMs: now.getTime() }
      this.persistTrustedTime(idStore, entry)
    }

    return evaluatePermit(entry.stored, now)
  }

  /**
   * A restart must not forget how far the clock already went (a clock set back offline would extend
   * the permit). Bounded writes; fire-and-forget: it never blocks nor fails the sale.
   */
  private persistTrustedTime (idStore: string, entry: Entry): void {
    const ports = this.ports

    if (!ports || !entry.row || !entry.stored) return
    const value = entry.stored.maxTrustedTimeMs

    if (value - (Number(entry.row.maxTrustedTimeMs) || 0) < TRUSTED_TIME_PERSIST_MS) return
    entry.row = { ...entry.row, maxTrustedTimeMs: value }
    void ports.repo.save(idStore, { maxTrustedTimeMs: value }).catch((error: unknown) => {
      console.error('licensing: trusted time not persisted:', error instanceof Error ? error.message : String(error))
    })
  }

  /** Renews in the background when due (at most every 5 min while offline). Never throws. */
  private refreshIfDue (idStore: string, entry: Entry, decision: LicenseDecision): void {
    const t = this.now().getTime()
    // Further away than one retry: it was set while the clock ran ahead and the clock was corrected since.
    const waiting = t < entry.nextRefreshAt && entry.nextRefreshAt - t <= REFRESH_RETRY_MS

    if (!this.isEnrolled(idStore, entry) || !decision.refreshDue || waiting) return
    entry.nextRefreshAt = t + REFRESH_RETRY_MS
    void this.refresh(idStore).catch(() => undefined)
  }

  async status (idStore: string, options: { isOwner: boolean, userId?: string | null }): Promise<LicenseStatus> {
    const mode = this.ports?.config.mode ?? 'OFF'

    if (!this.enabled) {
      return {
        licensing: 'DISABLED', mode, enrolled: false, state: 'ACTIVE', commercialAllowed: true, salesBlocked: false, openWork: false, message: null,
        trialEndsAt: null, entitledUntil: null, coverageEndsAt: null, planCode: null, ownerEmail: null, lastError: null
      }
    }
    const entry = await this.entry(idStore)
    const decision = this.decide(idStore, entry)
    const verdict = saleVerdict(mode, decision)
    const claims = entry.stored?.claims ?? null
    const openWork = !verdict.allowed && decision.state === 'BLOCKED_NO_LICENSE' && await this.hasOpenWork(idStore, options.userId ?? null)

    this.refreshIfDue(idStore, entry, decision)

    return {
      licensing: 'ENABLED',
      mode,
      enrolled: this.isEnrolled(idStore, entry),
      state: decision.state,
      commercialAllowed: decision.commercialAllowed,
      salesBlocked: !verdict.allowed,
      openWork,
      message: verdict.message,
      trialEndsAt: claims?.trialEndsAt ?? null,
      entitledUntil: claims?.entitledUntil ?? null,
      coverageEndsAt: claims?.coverageEndsAt ?? null,
      planCode: claims?.plan.code ?? null,
      ownerEmail: options.isOwner ? entry.row?.ownerEmail ?? null : null,
      lastError: options.isOwner ? entry.row?.lastError ?? null : null
    }
  }

  /** A failed read counts as open work: the store is never locked out of finishing it. */
  private async hasOpenWork (idStore: string, userId: string | null): Promise<boolean> {
    try {
      return await this.requirePorts().hasOpenWork(idStore, userId)
    } catch (error) {
      console.error('licensing: open work unavailable, assumed open:', error instanceof Error ? error.message : String(error))

      return true
    }
  }

  /**
   * Verdicts for a new sale and for open orders. OBSERVE (local or billing) only counts what would have been
   * blocked. A technical failure of our own (row read, device identity) never stops the register: it is logged
   * and the gate stays open; the commercial cutoff keeps working from the stored permit.
   */
  async gate (idStore: string): Promise<SaleGate> {
    if (!this.enabled) return OPEN_GATE
    try {
      const entry = await this.entry(idStore)
      const decision = this.decide(idStore, entry)

      this.refreshIfDue(idStore, entry, decision)
      const verdict = saleVerdict(this.ports!.config.mode, decision)

      if (verdict.wouldBlock && verdict.allowed) this.wouldBlockCount++
      if (verdict.allowed) return OPEN_GATE
      const message = verdict.message ?? BLOCK_MESSAGES.BLOCKED_UNPAID
      const now = trustedNow(entry.stored, this.now()).getTime()
      const cutoff = decision.cutoffAt?.getTime() ?? null
      const graceMs = Math.max(0, Number(entry.stored?.claims.openOrdersGraceSeconds) || 0) * 1000
      const openOrder = (openedAt: Date): string | null => cutoff !== null && openedAt.getTime() < cutoff && now < cutoff + graceMs ? null : message

      return { newSale: message, openOrder, settleOrder: entry.stored && decision.state !== 'BLOCKED_NO_LICENSE' ? openOrder : () => null }
    } catch (error) {
      if (error instanceof LicensingError) throw error
      console.error('licensing: verdict unavailable, sale allowed:', error instanceof Error ? error.message : String(error))

      return OPEN_GATE
    }
  }

  /** Guard for a NEW sale. Closing open orders, cash counts and reads never call it. */
  async assertSale (idStore: string): Promise<void> {
    const { newSale } = await this.gate(idStore)

    if (newSale) throw new LicensingError('LICENSE_REQUIRED', newSale)
  }

  /**
   * Message when the store has no plan and may not create or change anything, else null. Same verdict as a new
   * sale, except LICENSE_UNVERIFIED: without internet only sales stop, it is not a missing plan. A cash shift may be
   * opened while tabs or parked orders remain: charging them requires one. Never throws.
   */
  async writeBlock (idStore: string, mutation: string): Promise<string | null> {
    if (!this.enabled) return null
    try {
      const entry = await this.entry(idStore)
      const decision = this.decide(idStore, entry)

      this.refreshIfDue(idStore, entry, decision)
      const verdict = saleVerdict(this.ports!.config.mode, decision)

      if (verdict.allowed || decision.state === 'LICENSE_UNVERIFIED') return null
      if (mutation === 'openCashSession' && await this.ports!.hasOpenOrders(idStore)) return null

      return verdict.message
    } catch (error) {
      console.error('licensing: verdict unavailable, change allowed:', error instanceof Error ? error.message : String(error))

      return null
    }
  }

  get observedBlocks (): number { return this.wouldBlockCount }

  /** Installation id the broker assertion must be addressed to (aud) for this store. */
  installationIdFor (idStore: string): string {
    return this.requirePorts().identityFor(idStore).installationId
  }

  private async accept (idStore: string, entry: Entry, token: string): Promise<void> {
    const ports = this.requirePorts()
    let claims

    try {
      claims = verifyPermit(token, this.jwks ?? { keys: [] }, this.expected(idStore, entry))
    } catch (error) {
      // Unknown kid: a single JWKS reload, and only without pinned keys (development).
      if (!(error instanceof UnknownKeyError) || !ports.config.allowRemoteJwks) throw error
      this.jwks = await ports.billing.jwks()
      claims = verifyPermit(token, this.jwks, this.expected(idStore, entry))
    }
    if (isOlder(claims, entry.stored?.claims ?? null)) return
    // Re-anchored on the cloud (not the historical max): a clock that once jumped ahead and was then
    // corrected must not keep the store blocked forever. Every caller passes a permit just issued by billing.
    const iatMs = claims.iat * 1000
    const maxTrusted = Math.max(iatMs, Math.min(this.now().getTime(), iatMs + CLOUD_CLOCK_TOLERANCE_MS))

    entry.row = await ports.repo.save(idStore, {
      permit: token, permitSeq: claims.seq, permitIat: claims.iat, maxTrustedTimeMs: maxTrusted, lastRefreshAt: this.now(), lastError: null
    })
    entry.stored = { token, claims, maxTrustedTimeMs: maxTrusted }
    // Still blocked after a fresh permit: retry later instead of calling billing on every status/sale.
    const now = this.now()

    entry.nextRefreshAt = evaluatePermit(entry.stored, trustedNow(entry.stored, now)).commercialAllowed ? 0 : now.getTime() + REFRESH_RETRY_MS
  }

  /** Asks for a new permit. Offline keeps the stored one (connectivity is not debt). */
  async refresh (idStore: string): Promise<void> {
    const ports = this.requirePorts()

    await this.locked(idStore, async () => {
      const entry = await this.entry(idStore)

      if (!this.isEnrolled(idStore, entry)) throw new LicensingError('INVALID_STATE', 'Este comercio no tiene la suscripción activada')
      try {
        const identity = ports.identityFor(idStore)

        await this.accept(idStore, entry, (await ports.billing.entitlement(identity)).permit)
        // Enrollment may have ended without the trial (billing busy): billing starts it idempotently per store.
        if (entry.stored?.claims.reason === 'NO_TRIAL') await this.accept(idStore, entry, (await ports.billing.activateTrial(identity)).permit)
      } catch (error) {
        if (error instanceof BillingHttpError && error.code === 'INSTALLATION_REVOKED') {
          entry.stored = null
          entry.ownerTokens = {}
          entry.row = await ports.repo.save(idStore, {
            billingStoreId: null, ownerEmail: null, permit: null, permitSeq: null, permitIat: null,
            lastError: 'Este equipo fue desvinculado de la suscripción'
          })
          throw new LicensingError('LICENSE_REQUIRED', 'Este equipo fue desvinculado de la suscripción. Actívala de nuevo.')
        }
        const message = safeErrorMessage(error, 'Error al renovar la suscripción')

        entry.row = await ports.repo.save(idStore, { lastError: message })
        throw error instanceof LicensingError ? error : new LicensingError('BILLING_UNAVAILABLE', message)
      }
    })
  }

  /**
   * Second half of the activation: the broker assertion (aud = this store's installation, already verified
   * by the auth controller) is forwarded to billing with a proof of possession of the device key.
   * Then the free trial starts (idempotent per store in billing: a reinstall never restarts it).
   */
  async completeEnrollment (idStore: string, assertion: string): Promise<LicenseStatus> {
    const ports = this.requirePorts()
    const identity = ports.identityFor(idStore)
    const claims = decodePayload(assertion)

    if (!claims || claims.aud !== identity.installationId || typeof claims.sub !== 'string') {
      throw new LicensingError('FORBIDDEN', 'La respuesta del servicio de identidad no corresponde a este comercio.')
    }
    await this.locked(idStore, async () => {
      const entry = await this.entry(idStore)
      const now = Math.floor(this.now().getTime() / 1000)
      const deviceProof = identity.signJws({ iss: identity.installationId, aud: 'billing-enroll', sub: claims.sub, jti: randomUUID(), iat: now, exp: now + 120 })
      let enrolled: { storeId: string }

      try {
        enrolled = await ports.billing.enroll(identity, {
          assertion, deviceProof, store: { localStoreId: idStore, name: (await ports.storeName(idStore)).slice(0, 120) || 'Comercio' }
        })
      } catch (error) {
        if (error instanceof BillingHttpError) {
          throw new LicensingError('FORBIDDEN', error.code === 'DEVICE_LIMIT_REACHED'
            ? 'El plan ya tiene el número máximo de equipos activados.'
            : error.status === 401 ? 'No se pudo verificar tu cuenta de Google. Inténtalo de nuevo.' : 'El servicio de suscripciones rechazó la activación.')
        }
        // E.g. the device clock is off: shown to the owner until it is fixed.
        if (error instanceof LicensingError) entry.row = await ports.repo.save(idStore, { lastError: error.message.slice(0, 300) }).catch(() => entry.row)
        throw error
      }
      if (typeof enrolled?.storeId !== 'string' || !/^[\w-]{1,64}$/.test(enrolled.storeId)) throw invalidBillingResponse()
      const email = typeof claims.email === 'string' ? claims.email.toLowerCase().slice(0, 200) : null
      const changedStore = entry.row?.billingStoreId !== enrolled.storeId

      if (changedStore) entry.stored = null
      entry.ownerTokens = {}
      entry.row = await ports.repo.save(idStore, {
        installationId: identity.installationId,
        billingStoreId: enrolled.storeId,
        ownerEmail: email,
        lastError: null,
        ...(changedStore ? { permit: null, permitSeq: null, permitIat: null } : {})
      })
      try {
        await this.accept(idStore, entry, (await ports.billing.activateTrial(identity)).permit)
      } catch {
        // Trial already used (or billing busy): bring the current permit instead.
        try {
          await this.accept(idStore, entry, (await ports.billing.entitlement(identity)).permit)
        } catch (error) {
          // Enrolled without a permit yet: the next status/sale retries (and refresh() starts the trial).
          entry.nextRefreshAt = 0
          entry.row = await ports.repo.save(idStore, { lastError: safeErrorMessage(error, 'No se pudo obtener la suscripción') })
            .catch(() => entry.row)
        }
      }
    })

    return await this.status(idStore, { isOwner: true })
  }

  async plans (): Promise<CatalogPrice[]> {
    const ports = this.requirePorts()
    const prices = await this.billingCall(() => ports.billing.plans())

    if (!Array.isArray(prices)) throw invalidBillingResponse()

    return prices.filter(p => p && UUID.test(String(p.priceId)) && isText(p.planName) && isText(p.label) &&
      isCents(p.amountCents) && isCents(p.monthlyEquivalentCents) && /^[A-Z]{3}$/.test(String(p.currency)) && p.product === 'POS')
  }

  /** Owner session bound to this store and one scope, from a one-use link issued to the device. */
  private async ownerToken (idStore: string, entry: Entry, scope: OwnerScope = 'PAY'): Promise<string> {
    const ports = this.requirePorts()
    const t = this.now().getTime()
    const cached = entry.ownerTokens[scope]

    if (cached && cached.expiresAt - 30_000 > t) return cached.token
    const { code } = await this.billingCall(() => ports.billing.portalLink(ports.identityFor(idStore), scope))
    const session = await this.billingCall(() => ports.billing.exchangePortalLink(code))
    const expiresAt = Date.parse(session?.expiresAt)

    if (!session || session.storeId !== entry.row?.billingStoreId || session.scope !== scope ||
        !Number.isFinite(expiresAt) || expiresAt <= t || typeof session.token !== 'string' || !session.token) {
      throw invalidBillingResponse()
    }
    entry.ownerTokens[scope] = { token: session.token, expiresAt }

    return session.token
  }

  private async enrolledEntry (idStore: string): Promise<Entry> {
    const entry = await this.entry(idStore)

    if (!this.isEnrolled(idStore, entry)) throw new LicensingError('INVALID_STATE', 'Primero activa la prueba gratis de este comercio')

    return entry
  }

  /**
   * The stored license may be behind a payment already credited (webhook, another tab): paying again would buy a
   * second period. Same rule as the screen: no plans with ACTIVE, nor TRIALING with paid coverage ahead.
   * Without a fresh license nothing is charged: no attempt exists yet, so trying again is free.
   */
  private async assertPayable (idStore: string, entry: Entry): Promise<void> {
    try {
      await this.refresh(idStore)
    } catch (error) {
      if (error instanceof LicensingError && error.code !== 'BILLING_UNAVAILABLE') throw error
      throw new LicensingError('BILLING_UNAVAILABLE', 'No pudimos comprobar tu plan antes de cobrar. No se creó ningún pago: inténtalo en unos minutos.')
    }
    const { state } = this.decide(idStore, entry)
    const coverageEndsAt = Date.parse(entry.stored?.claims.coverageEndsAt ?? '')

    if (state === 'ACTIVE' || (state === 'TRIALING' && coverageEndsAt > trustedNow(entry.stored, this.now()).getTime())) {
      throw new LicensingError('CONFLICT', 'Tu plan ya está pagado. No pagues de nuevo.')
    }
  }

  /** Creates the payment attempt in billing; the amount always comes from the server price. */
  async checkout (idStore: string, priceId: string, idempotencyKey: string) {
    const ports = this.requirePorts()

    if (!UUID.test(priceId)) throw new LicensingError('NOT_FOUND', 'Plan no encontrado')
    if (!/^[\w-]{8,128}$/.test(idempotencyKey)) throw new LicensingError('CONFLICT', 'Clave de idempotencia inválida')
    const entry = await this.enrolledEntry(idStore)
    const billingStoreId = entry.row!.billingStoreId!
    // First: its long timeout wakes billing up, so the refresh below (10 s) finds it answering.
    const token = await this.ownerToken(idStore, entry)

    await this.assertPayable(idStore, entry)
    const r = await this.billingCall(async () => {
      try {
        return await ports.billing.owner<Record<string, unknown>>(
          token, 'POST', `/owner/stores/${encodeURIComponent(billingStoreId)}/checkout`, { priceId }, idempotencyKey
        )
      } catch (error) {
        // Billing just credited an earlier link: renew the license, so the screen stops offering to pay.
        if (error instanceof BillingHttpError && error.code === 'PAYMENT_ALREADY_APPROVED') await this.refresh(idStore).catch(() => undefined)
        throw error
      }
    })
    const checkout = r?.checkout as Record<string, unknown> | undefined
    const price = r?.price as Record<string, unknown> | undefined
    const url = checkout?.kind === 'REDIRECT' ? safeCheckoutUrl(checkout.url) : null

    if (!r || !UUID.test(String(r.attemptId)) || !isCents(r.amountCents) || !/^[A-Z]{3}$/.test(String(r.currency)) ||
        !isText(r.status, 64) || !isText(r.expiresAt, 40) || !checkout || (checkout.kind === 'REDIRECT' && url === null)) {
      throw invalidBillingResponse()
    }

    return {
      attemptId: String(r.attemptId),
      amountCents: r.amountCents,
      currency: String(r.currency),
      label: isText(price?.label) ? price!.label : '',
      expiresAt: String(r.expiresAt),
      status: String(r.status),
      url,
      instructions: isText(checkout.instructions, 4096) ? checkout.instructions : null
    }
  }

  /**
   * Attempt state; when approved, the permit is renewed right away. `licenseRenewed` (APPROVED only, else null)
   * is false when this device still blocks sales or billing did not apply the payment to the plan (an incident:
   * during the trial sales stay open anyway): the UI must not offer to pay again.
   * NOT_FOUND only when billing itself says the attempt does not exist for this store; any other failure
   * (outage, proxy 404) throws, so a payment in flight is never discarded by mistake.
   */
  async attempt (idStore: string, attemptId: string): Promise<{
    attemptId: string, status: string, expiresAt: string | null, coverageEndsAt: string | null, licenseRenewed: boolean | null, renewalError: string | null
  }> {
    const ports = this.requirePorts()

    if (!UUID.test(attemptId)) throw new LicensingError('NOT_FOUND', 'Pago no encontrado')
    const entry = await this.enrolledEntry(idStore)
    const token = await this.ownerToken(idStore, entry)
    const r = await this.billingCall(async () => {
      try {
        return await ports.billing.owner<Record<string, unknown>>(token, 'GET', `/owner/checkout-attempts/${encodeURIComponent(attemptId)}`)
      } catch (error) {
        if (error instanceof BillingHttpError && error.status === 404 && error.code === 'NOT_FOUND') return { attemptId, status: 'NOT_FOUND' }
        throw error
      }
    })

    if (!r || r.attemptId !== attemptId || !isText(r.status, 64)) throw invalidBillingResponse()
    let licenseRenewed: boolean | null = null
    let renewalError: string | null = null

    if (r.status === 'APPROVED') {
      // An older billing does not send it.
      const applied = r.obligationStatus === undefined || r.obligationStatus === null || r.obligationStatus === 'PAID'

      try {
        await this.refresh(idStore)
        licenseRenewed = this.decide(idStore, entry).commercialAllowed && applied
      } catch (error) {
        // refresh() already stored lastError.
        licenseRenewed = false
        renewalError = safeErrorMessage(error, 'No se pudo renovar la suscripción')
      }
      if (!licenseRenewed && !renewalError) {
        renewalError = applied
          ? 'El pago fue aprobado pero la suscripción aún no se refleja en este equipo. No pagues de nuevo: reintenta en unos minutos.'
          : 'El pago fue aprobado, pero está en revisión y aún no se aplica a tu plan. No pagues de nuevo: escribe a soporte.'
        entry.row = await ports.repo.save(idStore, { lastError: renewalError }).catch(() => entry.row)
      }
    }

    return {
      attemptId, status: String(r.status), expiresAt: isText(r.expiresAt, 40) ? r.expiresAt : null, coverageEndsAt: typeof r.coverageEndsAt === 'string' ? r.coverageEndsAt : null, licenseRenewed, renewalError
    }
  }

  private async readRenewal (idStore: string, entry: Entry, scope: OwnerScope): Promise<LicenseRenewal> {
    const ports = this.requirePorts()
    const billingStoreId = entry.row!.billingStoreId!
    const token = await this.ownerToken(idStore, entry, scope)
    const r = await this.billingCall(() => ports.billing.owner<Record<string, unknown>>(
      token, 'GET', `/owner/stores/${encodeURIComponent(billingStoreId)}/subscription`
    ))

    if (!r || r.storeId !== billingStoreId) throw invalidBillingResponse()
    const sub = r.subscription as Record<string, unknown> | null

    if (sub && typeof sub.cancelAtPeriodEnd !== 'boolean') throw invalidBillingResponse()

    return {
      renews: sub?.cancelAtPeriodEnd !== true,
      coverageEndsAt: isText(sub?.coverageEndsAt, 40) ? sub!.coverageEndsAt as string : null,
      accessEndsAt: isText(r.accessEndsAt, 40) ? r.accessEndsAt : null
    }
  }

  /** Read from billing every time: the permit does not carry it. */
  async renewal (idStore: string): Promise<LicenseRenewal> {
    return await this.readRenewal(idStore, await this.enrolledEntry(idStore), 'PAY')
  }

  /**
   * Cancels or resumes the renewal; the paid term is never shortened. Billing checks that the session owns the store
   * and repeats neither the change nor its record. What is returned is read afterwards, not assumed: a repeated key
   * answers what it answered the first time, which may no longer be the current state.
   */
  async setRenewal (idStore: string, renew: boolean, idempotencyKey: string): Promise<LicenseRenewal> {
    const ports = this.requirePorts()

    if (!/^[\w-]{8,128}$/.test(idempotencyKey)) throw new LicensingError('CONFLICT', 'Clave de idempotencia inválida')
    const entry = await this.enrolledEntry(idStore)
    const token = await this.ownerToken(idStore, entry, 'MANAGE')
    // After sending, a lost answer does not say whether billing applied it: never reported as "not changed".
    const uncertain = () => new LicensingError('BILLING_UNAVAILABLE', 'No pudimos confirmar el cambio. Revisa el estado de tu plan antes de intentarlo de nuevo.')

    try {
      await this.billingCall(() => ports.billing.owner<unknown>(
        token, 'POST', `/owner/stores/${encodeURIComponent(entry.row!.billingStoreId!)}/renewal`, { renew }, idempotencyKey
      ))
    } catch (error) {
      if (error instanceof LicensingError && error.code === 'BILLING_UNAVAILABLE') throw uncertain()
      throw error
    }
    // The reason billing gives once the term ends (canceled or unpaid) travels in the permit.
    await this.refresh(idStore).catch(() => undefined)

    return await this.readRenewal(idStore, entry, 'MANAGE').catch(() => { throw uncertain() })
  }

  private async billingCall<T> (fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (error) {
      if (error instanceof BillingHttpError) {
        if (error.status === 401 || error.status === 403) for (const entry of this.entries.values()) entry.ownerTokens = {}
        throw new LicensingError(error.status === 404 ? 'NOT_FOUND' : error.status >= 500 ? 'BILLING_UNAVAILABLE' : 'CONFLICT', BILLING_MESSAGES[error.code ?? ''] ?? error.message)
      }
      throw error
    }
  }
}
