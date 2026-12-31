/** @jest-environment node */
jest.mock('../main/factories/app-configuration-services.factory', () => ({ AppConfigurationServices: { getAll: { execute: jest.fn() } } }))

import {
 DEFAULT_STORE_TIMEZONE, loadStoreTimezone, loadStoreTimezoneSetting, parseTimezone
} from './store-timezone.reader'

describe('D8: zona horaria regional del comercio', () => {
  const reader = (value: unknown) => async () => [{ key: 'currency', value: 'COP' }, { key: 'timezone', value }]

  it('usa la zona configurada en StoreSettings', async () => {
    await expect(loadStoreTimezone('st-1', reader('America/Mexico_City'))).resolves.toBe('America/Mexico_City')
  })

  it('vacía, inválida, ausente o con error de lectura → America/Bogota', async () => {
    await expect(loadStoreTimezone('st-1', reader(''))).resolves.toBe(DEFAULT_STORE_TIMEZONE)
    await expect(loadStoreTimezone('st-1', reader('Marte/Olympus'))).resolves.toBe('America/Bogota')
    await expect(loadStoreTimezone('st-1', async () => [])).resolves.toBe('America/Bogota')
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    await expect(loadStoreTimezone('st-1', async () => { throw new Error('db') })).resolves.toBe('America/Bogota')
    await expect(loadStoreTimezoneSetting('', reader('America/Lima'))).resolves.toBeNull()
  })

  it('parseTimezone valida IANA', () => {
    expect(parseTimezone(' America/Lima ')).toBe('America/Lima')
    expect(parseTimezone(5)).toBeNull()
  })
})
