import type {
 DeliveryOutcome, DeliveryProvider, DeliveryRequest
} from '../../application/deliveries'

const STATUSES = new Set(['DELIVERED', 'PENDING', 'REJECTED'])
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

function parse(body: unknown): DeliveryOutcome {
  const value = body as { status?: unknown; reference?: unknown; reason?: unknown } | null

  if (!value || typeof value.status !== 'string' || !STATUSES.has(value.status)) throw new Error('DELIVERY_CONTRACT')

  return {
    status: value.status as DeliveryOutcome['status'],
    reference: typeof value.reference === 'string' && value.reference.length <= 120 ? value.reference : null,
    reason: typeof value.reason === 'string' ? value.reason.slice(0, 100) : null
  }
}

/**
 * Generic HTTP fulfilment adapter. Contract expected from the provider:
 *   POST {base}/deliveries  { idempotencyKey, merchantId, redemptionId, sku } -> { status, reference, reason? }
 *   GET  {base}/deliveries/{reference}                                        -> { status, reference, reason? }
 * status: DELIVERED | PENDING | REJECTED. The same idempotencyKey must return the original delivery.
 */
export class HttpDeliveryProvider implements DeliveryProvider {
  constructor(readonly name: string, private readonly baseUrl: URL, private readonly token: string, private readonly timeoutMs = 15_000) {
    if (baseUrl.protocol !== 'https:' && !(baseUrl.protocol === 'http:' && LOOPBACK.has(baseUrl.hostname))) throw new Error('DELIVERY_URL_INSECURE')
  }

  private async call(path: string, init: RequestInit): Promise<DeliveryOutcome> {
    const response = await fetch(new URL(path, this.baseUrl), {
      ...init,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(this.timeoutMs)
    }).catch(() => { throw new Error('DELIVERY_NETWORK') })

    if (response.status >= 500 || response.status === 429) throw new Error(`DELIVERY_HTTP_${response.status}`)
    if (!response.ok) return { status: 'REJECTED', reference: null, reason: `HTTP_${response.status}` }

    return parse(await response.json().catch(() => null))
  }

  submit(request: DeliveryRequest): Promise<DeliveryOutcome> {
    return this.call('deliveries', { method: 'POST', body: JSON.stringify(request) })
  }

  check(reference: string): Promise<DeliveryOutcome> {
    return this.call(`deliveries/${encodeURIComponent(reference)}`, { method: 'GET' })
  }
}

/** Configured only when REWARDS_DELIVERY_URL and REWARDS_DELIVERY_TOKEN are present. */
export function deliveryProviderFromEnv(env: NodeJS.ProcessEnv = process.env): DeliveryProvider | null {
  const url = env.REWARDS_DELIVERY_URL?.trim()
  const token = env.REWARDS_DELIVERY_TOKEN?.trim()

  if (!url || !token) return null
  const base = new URL(url.endsWith('/') ? url : `${url}/`)

  return new HttpDeliveryProvider((env.REWARDS_DELIVERY_PROVIDER ?? 'http').trim().slice(0, 40) || 'http', base, token)
}
