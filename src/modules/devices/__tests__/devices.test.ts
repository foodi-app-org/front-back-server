import { clientDeviceName, parseExtendedUserAgent } from '../../../shared/utils/deviceInfo.utils'
import { CreateDeviceUseCase } from '../application/use-cases/create-devices-store.usecase'
import { DEVICES_FETCH_LIMIT, DEVICES_LIST_LIMIT, GetAllDevicesUseCase } from '../application/use-cases/get-all-devices-store.usecase'
import { Device } from '../domain/entities/devices.entity'
import { DeviceAlreadyExistsError } from '../domain/errors/device-already-exists.error'
import { DeviceRepository, DeviceSeenPatch } from '../domain/repositories/devices.repository'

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
  getAll: jest.fn(async (_limit: number) => [] as Device[]),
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

it('GetAllDevicesUseCase: lista acotada', async () => {
  const r = repo(null)
  await new GetAllDevicesUseCase(r).execute()
  expect(r.getAll).toHaveBeenCalledWith(DEVICES_FETCH_LIMIT)
  expect(DEVICES_FETCH_LIMIT).toBe(200)
})

it('GetAllDevicesUseCase: con huellas compartidas devuelve 50 distintas, no menos', async () => {
  const r = repo(null)
  // 60 huellas, cada una usada por 2 usuarios: 120 filas en orden de uso reciente.
  const rows = Array.from({ length: 60 }, (_, i) => [
    new Device({ ...input, deviceId: `fp-${i}`, dState: 0, userId: 'u1' } as any),
    new Device({ ...input, deviceId: `fp-${i}`, dState: 0, userId: 'u2' } as any)
  ]).flat()
  r.getAll.mockImplementationOnce(async (limit: number) => rows.slice(0, limit))
  const list = await new GetAllDevicesUseCase(r).execute()
  expect(list).toHaveLength(DEVICES_LIST_LIMIT)
  expect(new Set(list?.map(d => d.deviceId)).size).toBe(50)
  expect(list?.[0].deviceId).toBe('fp-0')
  expect(list?.[49].deviceId).toBe('fp-49')
})

it('GetAllDevicesUseCase: un solo registro por huella (el más reciente primero)', async () => {
  const r = repo(null)
  const rows = [
    new Device({ ...input, dState: 0, userId: 'u2' } as any),
    new Device({ ...input, dState: 0, userId: 'u1' } as any),
    new Device({ ...input, deviceId: 'fp-2', dState: 0, userId: 'u1' } as any)
  ]
  r.getAll.mockResolvedValueOnce(rows)
  const list = await new GetAllDevicesUseCase(r).execute()
  expect(list).toHaveLength(2)
  expect(list?.[0]).toBe(rows[0])
  expect(list?.[1].deviceId).toBe('fp-2')
})
