/** @jest-environment node */
import { MediaSourceError } from '../domain/media-source'
import {
 buildService, codeOf, connected, DAY, fakeGateway, jpegBytes, vault
} from './support/fakes'

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((_resolve, _reject) => { resolve = _resolve; reject = _reject })

  return { promise, resolve, reject }
}
const tick = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

describe('MediaSourcesService', () => {
  it('guarda el token cifrado y nunca lo devuelve', async () => {
    const { service, repository } = buildService()
    const view = await service.completeAuthorization('user-1', 'tx', 'assertion')

    expect(view).toMatchObject({ state: 'CONNECTED', username: 'mi.tienda' })
    expect(JSON.stringify(view)).not.toContain('token')
    expect(repository.row?.tokenCipher).not.toContain('token-1')
    expect(vault.open(String(repository.row?.tokenCipher), 'store-a:INSTAGRAM')).toBe('token-1')
  })

  it('el token copiado a otro comercio no se puede abrir', async () => {
    const { service, repository, gateway } = buildService({ storeId: 'store-b' })

    repository.row = connected('store-a')
    expect(await codeOf(service.page(null))).toBe('EXPIRED')
    expect(gateway.page).not.toHaveBeenCalled()
  })

  it.each([
    ['sin conexión', null, 'NOT_CONNECTED'],
    ['vencida', { tokenExpiresAt: new Date(Date.now() - 1) }, 'EXPIRED'],
    ['revocada', { revoked: true }, 'REVOKED']
  ])('cuenta %s: no consulta a Instagram', async (_name, overrides, code) => {
    const { service, repository, gateway } = buildService()

    repository.row = overrides && connected('store-a', overrides)
    expect(await codeOf(service.page(null))).toBe(code)
    expect(await codeOf(service.image('1'))).toBe(code)
    expect(gateway.page).not.toHaveBeenCalled()
  })

  it('el estado se lee del equipo: abrir el POS sin internet no llama al proveedor', async () => {
    const { service, repository, gateway } = buildService()

    repository.row = connected()
    expect((await service.connection()).state).toBe('CONNECTED')
    expect(Object.values(gateway).every(mock => (mock as jest.Mock).mock.calls.length === 0)).toBe(true)
  })

  it('une solicitudes iguales, usa caché y la actualización manual la descarta', async () => {
    const { service, repository, gateway } = buildService()

    repository.row = connected()
    await Promise.all([service.page(null), service.page(null), service.page(null)])
    await service.page(null)
    expect(gateway.page).toHaveBeenCalledTimes(1)
    await service.page(null, true)
    expect(gateway.page).toHaveBeenCalledTimes(2)
  })

  it('un fallo no queda en caché', async () => {
    const page = jest.fn().mockRejectedValueOnce(new MediaSourceError('OFFLINE')).mockResolvedValue({ items: [], nextCursor: null })
    const { service, repository } = buildService({ gateway: fakeGateway({ page }) as never })

    repository.row = connected()
    expect(await codeOf(service.page(null))).toBe('OFFLINE')
    expect(repository.row?.revoked).toBe(false)
    expect(await codeOf(service.page(null))).toBe('OK')
  })

  it('un acceso retirado marca la conexión para reconectar', async () => {
    const page = jest.fn().mockRejectedValue(new MediaSourceError('REVOKED'))
    const { service, repository } = buildService({ gateway: fakeGateway({ page }) as never })

    repository.row = connected()
    expect(await codeOf(service.page(null))).toBe('REVOKED')
    expect((await service.connection()).state).toBe('REVOKED')
  })

  it('una respuesta de revocación tardía no afecta a la cuenta reconectada', async () => {
    const pending = deferred<never>()
    const { service, repository } = buildService({ gateway: fakeGateway({ page: jest.fn(async () => await pending.promise) }) as never })

    repository.row = connected()
    const late = codeOf(service.page(null))

    await tick()
    await service.completeAuthorization('user-1', 'tx', 'assertion')
    pending.reject(new MediaSourceError('REVOKED'))
    expect(await late).toBe('REVOKED')
    expect((await service.connection()).state).toBe('CONNECTED')
  })

  describe('renovación del token', () => {
    const old = { tokenRefreshedAt: new Date(Date.now() - 40 * DAY), tokenExpiresAt: new Date(Date.now() + 20 * DAY) }

    it('renueva una sola vez con solicitudes simultáneas', async () => {
      const { service, repository, gateway } = buildService()

      repository.row = connected('store-a', old)
      await Promise.all([service.page(null), service.page('abc'), service.image('5')])
      expect(gateway.refresh).toHaveBeenCalledTimes(1)
      expect(vault.open(String(repository.row?.tokenCipher), 'store-a:INSTAGRAM')).toBe('token-2')
    })

    it('desconectar durante la renovación no revive la conexión', async () => {
      const refresh = deferred<{ accessToken: string, expiresAt: Date }>()
      const { service, repository } = buildService({ gateway: fakeGateway({ refresh: jest.fn(async () => await refresh.promise) }) as never })

      repository.row = connected('store-a', old)
      const page = service.page(null).catch(() => undefined)

      await tick()
      await service.disconnect()
      refresh.resolve({ accessToken: 'token-2', expiresAt: new Date(Date.now() + 60 * DAY) })
      await page
      expect(repository.row).toBeNull()
    })

    it('si la renovación falla sigue con el token vigente', async () => {
      const gateway = fakeGateway({ refresh: jest.fn().mockRejectedValue(new MediaSourceError('OFFLINE')) })
      const { service, repository } = buildService({ gateway: gateway as never })

      repository.row = connected('store-a', old)
      expect(await codeOf(service.page(null))).toBe('OK')
      expect(gateway.page).toHaveBeenCalledWith('token-1', '1789', null)
    })
  })

  describe('importación', () => {
    const importing = (overrides: Parameters<typeof fakeGateway>[0]) => {
      const built = buildService({ gateway: fakeGateway(overrides) as never })

      built.repository.row = connected()

      return built
    }

    it('entrega los bytes verificados con su tipo real', async () => {
      const image = await importing({}).service.image('99')

      expect(image).toMatchObject({ mimeType: 'image/jpeg', width: 1080, height: 1350 })
    })

    it.each([
      ['video', { asset: jest.fn(async () => ({ id: '1', kind: 'VIDEO', previewUrl: 'https://x.fbcdn.net/v' })) }, 'NOT_A_PHOTO'],
      ['sin archivo', { asset: jest.fn(async () => ({ id: '1', kind: 'PHOTO', previewUrl: null })) }, 'NOT_FOUND'],
      ['HTML con nombre de imagen', { download: jest.fn(async () => Buffer.from('<html><script>alert(1)</script></html>')) }, 'INVALID_IMAGE'],
      ['imagen cortada', { download: jest.fn(async () => jpegBytes(100, 100).subarray(0, 20)) }, 'INVALID_IMAGE'],
      ['bomba de píxeles', { download: jest.fn(async () => jpegBytes(11_000, 11_000)) }, 'IMAGE_TOO_LARGE'],
      ['lado excesivo', { download: jest.fn(async () => jpegBytes(65_000, 10)) }, 'IMAGE_TOO_LARGE'],
      ['descarga interrumpida', { download: jest.fn().mockRejectedValue(new MediaSourceError('DOWNLOAD_INTERRUPTED')) }, 'DOWNLOAD_INTERRUPTED']
    ])('rechaza: %s', async (_name, overrides, code) => {
      const { service, runtime } = importing(overrides as never)

      expect(await codeOf(service.image('1'))).toBe(code)
      expect(runtime.downloads).toBe(0)
    })

    it('limita las descargas simultáneas y libera el cupo', async () => {
      const gate = deferred<Buffer>()
      const { service, runtime } = importing({ download: jest.fn(async () => await gate.promise) })
      const running = [service.image('1'), service.image('2'), service.image('3')]

      expect(await codeOf(service.image('4'))).toBe('BUSY')
      gate.resolve(jpegBytes(10, 10))
      await Promise.all(running)
      expect(runtime.downloads).toBe(0)
      expect(await codeOf(service.image('4'))).toBe('OK')
    })

    it.each(['../me', '1/../2', '1?fields=x', '', 'abc'])('identificador no válido: %s', async id => {
      const { service } = importing({})

      expect(await codeOf(service.image(id))).toBe('INVALID_INPUT')
    })
  })

  it('rechaza cursores manipulados', async () => {
    const { service, repository } = buildService()

    repository.row = connected()
    expect(await codeOf(service.page('a&access_token=x'))).toBe('INVALID_INPUT')
  })
})
