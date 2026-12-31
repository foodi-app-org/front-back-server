/** @jest-environment node */
import {
 HttpSyncTransport, parseSyncLinks, SyncTransportError
} from './sync-client'

describe('Rewards sync client', () => {
  const link = { storeId: 'store-a', installationId: 'inst-1', token: 't'.repeat(43) }
  const request = { merchantId: 'store-a', installationId: 'inst-1', events: [], watermark: null }
  const realFetch = global.fetch

  afterEach(() => { global.fetch = realFetch })

  it('requires HTTPS except on loopback', () => {
    expect(() => new HttpSyncTransport('http://rewards.example.com')).toThrow('REWARDS_SYNC_URL_INSECURE')
    expect(() => new HttpSyncTransport('http://127.0.0.1:4000')).not.toThrow()
    expect(() => new HttpSyncTransport('https://rewards.example.com')).not.toThrow()
  })

  it('validates installation links', () => {
    expect(parseSyncLinks(undefined)).toEqual([])
    expect(parseSyncLinks(JSON.stringify([link]))).toEqual([link])
    expect(() => parseSyncLinks('{')).toThrow('REWARDS_SYNC_LINKS_INVALID')
    expect(() => parseSyncLinks(JSON.stringify([{ ...link, token: 'short' }]))).toThrow('REWARDS_SYNC_LINKS_INVALID')
  })

  it('sends the bearer credential and keeps only well-formed acknowledgements', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ acks: [{ eventId: 'e1', status: 'ACCEPTED' }, { eventId: 'e2', status: 'BOGUS' }, null] }) })

    global.fetch = fetchMock as never
    const acks = await new HttpSyncTransport('https://rewards.example.com').send(link, request)

    expect(acks).toEqual([{ eventId: 'e1', status: 'ACCEPTED' }])
    const [url, init] = fetchMock.mock.calls[0]

    expect(String(url)).toBe('https://rewards.example.com/api/rewards/sync/v1/batches')
    expect(init.headers.authorization).toBe(`Bearer ${link.token}`)
    expect(JSON.parse(init.body)).toEqual(request)
  })

  it('turns HTTP, network and contract failures into retryable transport errors', async () => {
    const transport = new HttpSyncTransport('https://rewards.example.com')

    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 401 }) as never
    await expect(transport.send(link, request)).rejects.toEqual(new SyncTransportError('HTTP_401'))
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) as never
    await expect(transport.send(link, request)).rejects.toEqual(new SyncTransportError('NETWORK'))
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) }) as never
    await expect(transport.send(link, request)).rejects.toEqual(new SyncTransportError('CONTRACT'))
  })
})
