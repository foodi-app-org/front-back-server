import { randomBytes, randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

const DEFAULT_AUTH_BROKER_URL = 'https://auth-broker-service.vercel.app'
const TX_TTL_MS = 10 * 60_000
const SECRET = /^[A-Za-z0-9_-]{40,100}$/

interface PendingIdentity {
  sessionId: string
  installationId: string
  purpose: 'LOGIN' | 'INVITATION'
  storeId: string | null
  invitationRef: string | null
  expectedEmail: string | null
  invitationToken: string | null
  oidcNonce: string
  expiresAt: number
}

export interface ClaimedIdentityContext {
  purpose: 'LOGIN' | 'INVITATION'
  storeId: string | null
  invitationRef: string | null
  expectedEmail: string | null
  invitationToken: string | null
  sessionId: string
  installationId: string
  oidcNonce: string
}

interface BrokerReply {
  transactionId?: string
  authorizationUrl?: string
  expiresAt?: string
  error?: string
}

const requestJson = async <T>(url: string, body: unknown): Promise<{ status: number, body: T }> => {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    throw new Error('El servicio de identidad debe usar HTTPS.')
  }
  const transport = parsed.protocol === 'https:' ? httpsRequest : httpRequest
  const payload = JSON.stringify(body)
  return await new Promise((resolve, reject) => {
    const req = transport(parsed, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
      timeout: 8_000
    }, response => {
      let text = ''
      response.setEncoding('utf8')
      response.on('data', chunk => {
        text += chunk
        if (text.length > 128 * 1024) req.destroy(new Error('Respuesta del broker demasiado grande.'))
      })
      response.on('end', () => {
        try { resolve({ status: response.statusCode ?? 502, body: text ? JSON.parse(text) as T : {} as T }) } catch { reject(new Error('Respuesta inválida del servicio de identidad.')) }
      })
    })
    req.on('timeout', () => req.destroy(new Error('El servicio de identidad no respondió a tiempo.')))
    req.on('error', reject)
    req.end(payload)
  })
}

export class IdentityBrokerService {
  /** Pending local transactions are intentionally owned by the POS process, not Vercel. */
  private readonly pending = new Map<string, PendingIdentity>()
  private readonly installationId = process.env.POS_INSTALLATION_ID &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(process.env.POS_INSTALLATION_ID)
    ? process.env.POS_INSTALLATION_ID
    : randomUUID()

  async start(input: {
    purpose: 'LOGIN' | 'INVITATION'
    storeId?: string | null
    invitationRef?: string | null
    expectedEmail?: string | null
    invitationToken?: string | null
    returnOrigin: string
    callbackUrl?: string
    callbackSecret?: string
  }): Promise<{ transactionId: string, authorizationUrl: string, expiresAt: string }> {
    this.prune()
    if (this.pending.size >= 2_000) throw new Error('Hay demasiados inicios de sesión pendientes. Intenta nuevamente.')
    if ((input.callbackUrl || input.callbackSecret) && (!input.callbackUrl || !input.callbackSecret || !SECRET.test(input.callbackSecret))) {
      throw new Error('No se pudo preparar el retorno seguro al escritorio.')
    }
    const transactionId = randomUUID()
    const sessionId = randomUUID()
    const oidcNonce = randomBytes(32).toString('base64url')
    const brokerUrl = (process.env.AUTH_BROKER_URL || DEFAULT_AUTH_BROKER_URL).replace(/\/+$/, '')
    const response = await requestJson<BrokerReply>(`${brokerUrl}/api/v1/transactions`, {
      transactionId,
      installationId: this.installationId,
      nonce: oidcNonce,
      returnOrigin: input.returnOrigin,
      ...(input.callbackUrl ? { callbackUrl: input.callbackUrl, callbackSecret: input.callbackSecret } : {})
    })
    if (response.status !== 201 || response.body.transactionId !== transactionId || !response.body.authorizationUrl) {
      const code = response.body.error
      throw new Error(code ? `El servicio de identidad rechazó el inicio (${code}).` : 'No fue posible iniciar la autenticación segura.')
    }
    const authUrl = new URL(response.body.authorizationUrl)
    const localDev = ['localhost', '127.0.0.1'].includes(authUrl.hostname)
    if (authUrl.origin !== new URL(brokerUrl).origin || (authUrl.protocol !== 'https:' && !localDev) ||
        !/^\/authorize\/[0-9a-f-]{36}$/i.test(authUrl.pathname) || !authUrl.searchParams.has('state') || authUrl.searchParams.size !== 1) {
      throw new Error('El broker devolvió una dirección de autenticación no permitida.')
    }
    this.pending.set(transactionId, {
      sessionId, installationId: this.installationId,
      purpose: input.purpose, storeId: input.storeId ?? null, invitationRef: input.invitationRef ?? null,
      expectedEmail: input.expectedEmail ?? null, invitationToken: input.invitationToken ?? null,
      oidcNonce,
      expiresAt: Date.now() + TX_TTL_MS
    })
    return { transactionId, authorizationUrl: authUrl.toString(), expiresAt: response.body.expiresAt ?? new Date(Date.now() + TX_TTL_MS).toISOString() }
  }

  /** Read-only lookup so invalid credentials cannot burn a legitimate local transaction. */
  getPending(transactionId: unknown): ClaimedIdentityContext | null {
    this.prune()
    if (typeof transactionId !== 'string') return null
    const pending = this.pending.get(transactionId)
    if (!pending) return null
    const { purpose, storeId, invitationRef, expectedEmail, invitationToken, sessionId, installationId, oidcNonce } = pending
    return {
      purpose, storeId, invitationRef, expectedEmail, invitationToken, sessionId, installationId, oidcNonce
    }
  }

  /** Synchronous atomic consume. Exactly one concurrent request receives the context. */
  consume(transactionId: unknown): ClaimedIdentityContext | null {
    if (typeof transactionId !== 'string') return null
    const context = this.getPending(transactionId)
    if (!context) return null
    this.pending.delete(transactionId)
    return context
  }

  private prune(): void {
    const now = Date.now()
    for (const [id, tx] of this.pending) if (tx.expiresAt <= now) this.pending.delete(id)
  }
}

export const identityBroker = new IdentityBrokerService()
