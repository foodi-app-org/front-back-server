/** Version of the reference documentation consulted on 2026-12-24. */
export const INSTAGRAM_API_VERSION = 'v27.0'
const GRAPH_ORIGIN = 'https://graph.instagram.com'
/** CDNs of Meta that serve the files returned by the API. */
const CDN_SUFFIXES = ['.cdninstagram.com', '.fbcdn.net']

type Env = Readonly<Record<string, string | undefined>>

/**
 * Simulated Meta for end-to-end tests: loopback only, and only inside an isolated run
 * (POS_DB_ISOLATION_ROOT), so an installation can never be pointed to another server.
 */
export const mockOrigin = (env: Env = process.env): string | null => {
  const raw = env.POS_INSTAGRAM_MOCK_ORIGIN

  if (!raw || !env.POS_DB_ISOLATION_ROOT || env.NODE_ENV === 'production') return null
  const url = new URL(raw)

  return url.protocol === 'http:' && url.hostname === '127.0.0.1' ? url.origin : null
}

export const graphOrigin = (env: Env = process.env): string => mockOrigin(env) ?? GRAPH_ORIGIN

export const isGraphUrl = (url: URL): boolean => url.origin === graphOrigin()

export const isMediaUrl = (url: URL): boolean =>
  url.origin === mockOrigin() ||
  (url.protocol === 'https:' && url.port === '' && CDN_SUFFIXES.some(suffix => url.hostname.endsWith(suffix)))

/** Address safe to display or download, or null. */
export const mediaUrlOrNull = (raw: unknown): string | null => {
  if (typeof raw !== 'string' || raw === '') return null
  try {
    const url = new URL(raw)

    return isMediaUrl(url) && !url.username && !url.password ? url.toString() : null
  } catch {
    return null
  }
}
