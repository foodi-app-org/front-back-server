import { clientDeviceName, parseExtendedUserAgent } from '../../../shared/utils/deviceInfo.utils'
import { CreateDeviceUseCase } from '../application/use-cases/create-devices-store.usecase'
import {
 DEVICES_FETCH_LIMIT, DEVICES_LIST_LIMIT, GetAllDevicesUseCase
} from '../application/use-cases/get-all-devices-store.usecase'
import { Device } from '../domain/entities/devices.entity'
import { DeviceAlreadyExistsError } from '../domain/errors/device-already-exists.error'
import { DeviceRepository, DeviceSeenPatch } from '../domain/repositories/devices.repository'
import { isServerAddress } from '../infrastructure/services/server-address'

const UA = {
  macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  winEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  androidTablet: 'Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
}

describe('parseExtendedUserAgent: solo datos del cliente', () => {
  it.each([
    ['macChrome', 'Chrome', 'macOS', 'Desktop', '', 'Chrome en macOS'],
    ['winEdge', 'Edge', 'Windows', 'Desktop', '10/11', 'Edge en Windows'],
    ['iphone', 'Safari', 'iOS', 'Mobile', '17.2', 'Safari en iPhone'],
    ['ipad', 'Safari', 'iOS', 'Tablet', '16.6', 'Safari en iPad'],
    ['android', 'Chrome', 'Android', 'Mobile', '14', 'Chrome en Pixel'],
    ['androidTablet', 'Chrome', 'Android', 'Tablet', '13', 'Chrome en Android']
  ] as const)('%s', (key, browser, os, type, osVersion, name) => {
    const info = parseExtendedUserAgent(UA[key], '10.0.0.5')

    expect({ browser: info.family, os: info.os, platform: info.platform, type: info.device, osVersion: info.short_name, name: clientDeviceName(info) })
      .toEqual({ browser, os, platform: os, type, osVersion, name })
    expect(info.ip).toBe('10.0.0.5')
  })

  it('agente vacío: valores desconocidos, nunca la CPU ni el sistema del servidor', () => {
    const info = parseExtendedUserAgent('')

    expect(info.platform).toBe('Unknown')
    expect(info.short_name).toBe('')
    expect(clientDeviceName(info)).toBe('Navegador')
  })
})

const repo = (existing: Device | null): jest.Mocked<DeviceRepository> => ({
  create: jest.fn(async (d: Device) => d),
  getAll: jest.fn(async (_limit: number, _userId?: string) => [] as Device[]),
  accountsOf: jest.fn(async (ids: string[]) => new Map(ids.map(id => [id, { name: `Nombre ${id}`, email: `${id}@x.co` }]))),
  findByDeviceId: jest.fn(async (_deviceId: string) => null),
  findByDeviceAndUser: jest.fn(async (_deviceId: string, _userId: string | null) => existing),
  markSeen: jest.fn(async (_dId: string, _patch: DeviceSeenPatch): Promise<void> => undefined)
})
const input = { userId: 'u1', deviceId: 'fp-1', deviceName: 'Chrome en macOS', os: 'macOS', ip: '10.0.0.5', dState: 0 }

describe('CreateDeviceUseCase', () => {
  it('dispositivo nuevo para el usuario: lo crea con la huella del cliente', async () => {
    const r = repo(null)
    const created = await new CreateDeviceUseCase(r).execute(input)

    expect(r.findByDeviceAndUser).toHaveBeenCalledWith('fp-1', 'u1')
    expect(created).toMatchObject({ deviceId: 'fp-1', userId: 'u1', deviceName: 'Chrome en macOS' })
    expect(r.markSeen).not.toHaveBeenCalled()
  })

  it('mismo navegador y usuario: actualiza el último acceso, no duplica', async () => {
    const existing = new Device({ deviceId: 'fp-1', userId: 'u1', deviceName: 'viejo', dState: 0 })
    const r = repo(existing)
    const seen = await new CreateDeviceUseCase(r).execute({ ...input, ip: '10.0.0.9' })

    expect(r.create).not.toHaveBeenCalled()
    expect(r.markSeen).toHaveBeenCalledWith(existing.dId, expect.objectContaining({ deviceName: 'Chrome en macOS', ip: '10.0.0.9' }))
    expect(seen).toMatchObject({ dId: existing.dId, ip: '10.0.0.9' })
  })
})

describe('CreateDeviceUseCase: sin duplicados', () => {
  it('inserción concurrente perdida (índice único): refresca la fila ganadora, no falla', async () => {
    const winner = new Device({ ...input, dState: 0, userId: 'u1', deviceName: 'Chrome en macOS' } as any)
    const r = repo(null)

    ;(r.findByDeviceAndUser as jest.Mock)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(winner)
    r.create.mockRejectedValueOnce(new DeviceAlreadyExistsError())
    const seen = await new CreateDeviceUseCase(r).execute({ ...input, ip: '10.0.0.9' })

    expect(r.create).toHaveBeenCalledTimes(1)
    expect(r.markSeen).toHaveBeenCalledWith(winner.dId, expect.objectContaining({ ip: '10.0.0.9' }))
    expect(seen).toMatchObject({ dId: winner.dId, ip: '10.0.0.9' })
  })

  it('error distinto de duplicado: se propaga', async () => {
    const r = repo(null)

    r.create.mockRejectedValueOnce(new Error('db down'))
    await expect(new CreateDeviceUseCase(r).execute(input)).rejects.toThrow('db down')
    expect(r.markSeen).not.toHaveBeenCalled()
  })
})

const owner = { userId: 'u1', isOwner: true }

it('GetAllDevicesUseCase: lista acotada', async () => {
  const r = repo(null)

  await new GetAllDevicesUseCase(r).execute(owner)
  expect(r.getAll).toHaveBeenCalledWith(DEVICES_FETCH_LIMIT, undefined)
  expect(DEVICES_FETCH_LIMIT).toBe(200)
})

it('GetAllDevicesUseCase: el dueño ve cada navegador por cuenta, con quién inició sesión', async () => {
  const r = repo(null)
  const rows = [
    new Device({ ...input, dState: 0, userId: 'u2' } as any),
    new Device({ ...input, dState: 0, userId: 'u1' } as any),
    new Device({ ...input, dState: 0, userId: 'u1' } as any),
    new Device({ ...input, deviceId: 'fp-2', dState: 0, userId: 'u1' } as any)
  ]

  r.getAll.mockResolvedValueOnce(rows)
  const list = await new GetAllDevicesUseCase(r).execute(owner)

  expect(list?.map(d => [d.deviceId, d.userId, d.userName, d.userEmail])).toEqual([
    ['fp-1', 'u2', 'Nombre u2', 'u2@x.co'],
    ['fp-1', 'u1', 'Nombre u1', 'u1@x.co'],
    ['fp-2', 'u1', 'Nombre u1', 'u1@x.co']
  ])
  expect(r.accountsOf).toHaveBeenCalledWith(['u2', 'u1'])
})

it('GetAllDevicesUseCase: como máximo 50', async () => {
  const r = repo(null)
  const rows = Array.from({ length: 120 }, (_, i) => new Device({ ...input, deviceId: `fp-${i}`, dState: 0 } as any))

  r.getAll.mockImplementationOnce(async (limit: number) => rows.slice(0, limit))
  const list = await new GetAllDevicesUseCase(r).execute(owner)

  expect(list).toHaveLength(DEVICES_LIST_LIMIT)
  expect(list?.[49].deviceId).toBe('fp-49')
})

it('GetAllDevicesUseCase: un empleado solo consulta sus propios dispositivos', async () => {
  const r = repo(null)

  await new GetAllDevicesUseCase(r).execute({ userId: 'emp-1', isOwner: false })
  expect(r.getAll).toHaveBeenCalledWith(DEVICES_FETCH_LIMIT, 'emp-1')
})

it('GetAllDevicesUseCase: un empleado con huella ve solo este navegador; el dueño ignora la huella', async () => {
  const rows = [
    new Device({ ...input, dState: 0, userId: 'emp-1' } as any),
    new Device({ ...input, deviceId: 'fp-2', dState: 0, userId: 'emp-1' } as any)
  ]
  const r = repo(null)

  r.getAll.mockResolvedValue(rows)
  const mine = await new GetAllDevicesUseCase(r).execute({ userId: 'emp-1', isOwner: false, deviceId: 'fp-2' })

  expect(mine?.map(d => d.deviceId)).toEqual(['fp-2'])
  const all = await new GetAllDevicesUseCase(r).execute({ userId: 'u1', isOwner: true, deviceId: 'fp-2' })

  expect(all).toHaveLength(2)
})

it('GetAllDevicesUseCase: sin cuenta ni propiedad no lista nada', async () => {
  const r = repo(null)

  expect(await new GetAllDevicesUseCase(r).execute({ userId: null, isOwner: false })).toEqual([])
  expect(r.getAll).not.toHaveBeenCalled()
})

describe('GetAllDevicesUseCase: el mismo navegador en el equipo del servidor', () => {
  const local = (ip: string | null | undefined): boolean => ip === '::1' || ip === '127.0.0.1' || ip === '192.168.10.10'
  const row = (deviceId: string, ip: string, extra: Record<string, unknown> = {}): Device =>
    new Device({ ...input, dState: 0, userId: 'u1', deviceName: 'Chrome en macOS', deviceId, ip, ...extra } as any)

  it('abierto por localhost, 127.0.0.1 y la IP de red cuenta una vez por cuenta (la entrada más reciente)', async () => {
    const r = repo(null)

    r.getAll.mockResolvedValueOnce([
      row('fp-lan', '192.168.10.10'),
      row('fp-lan', '192.168.10.10', { userId: 'u2' }),
      row('fp-localhost', '::1'),
      row('fp-loopback', '127.0.0.1'),
      row('fp-desktop', '::1', { deviceName: 'Electron en macOS' })
    ])
    const list = await new GetAllDevicesUseCase(r, local).execute(owner)

    expect(list?.map(d => [d.deviceId, d.userId])).toEqual([['fp-lan', 'u1'], ['fp-lan', 'u2'], ['fp-desktop', 'u1']])
  })

  it('dentro del grupo gana la entrada del navegador que consulta («Este dispositivo»)', async () => {
    const r = repo(null)
    const recent = new Date('2026-12-23T05:00:00Z')

    r.getAll.mockResolvedValueOnce([
      row('fp-lan', '192.168.10.10', { updatedAt: recent }),
      row('fp-localhost', '::1', { updatedAt: new Date('2026-12-23T03:00:00Z') })
    ])
    const list = await new GetAllDevicesUseCase(r, local).execute({ ...owner, deviceId: 'fp-localhost' })

    expect(list?.map(d => d.deviceId)).toEqual(['fp-localhost'])
    // El último acceso es el del grupo, no el de la entrada antigua de este origen.
    expect(list?.[0].updatedAt).toEqual(recent)
  })

  it('otros equipos no se agrupan: dos teléfonos iguales siguen siendo dos', async () => {
    const r = repo(null)

    r.getAll.mockResolvedValueOnce([
      row('fp-a', '192.168.10.11', { deviceName: 'Chrome en Android' }),
      row('fp-b', '192.168.10.12', { deviceName: 'Chrome en Android' })
    ])
    const list = await new GetAllDevicesUseCase(r, local).execute(owner)

    expect(list?.map(d => d.deviceId)).toEqual(['fp-a', 'fp-b'])
  })
})

describe('isServerAddress', () => {
  it('reconoce loopback (también mapeado a IPv4) y descarta lo vacío o ajeno', () => {
    expect(isServerAddress('::1')).toBe(true)
    expect(isServerAddress('127.0.0.1')).toBe(true)
    expect(isServerAddress('::ffff:127.0.0.1')).toBe(true)
    expect(isServerAddress('203.0.113.77')).toBe(false)
    expect(isServerAddress(null)).toBe(false)
    expect(isServerAddress('')).toBe(false)
  })
})
